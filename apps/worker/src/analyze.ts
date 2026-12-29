import { type EmailInsight, type InsightOutput, type Priority, truncateSanitized } from "@eei/core";
import {
  countFailedRuns,
  getReceivedEmail,
  hasInsight,
  insertInsight,
  listEarlier,
  listUnanalyzed,
  type MailboxRef,
  withOrg,
} from "@eei/db";
import { analyzeEmail, type CategoryHint, type ResolvedModel } from "@eei/llm";
import { checkGenerated } from "@eei/pii";
import { type ModelTaskDeps, runModelTask } from "./model-task.js";
import type { MessageJob } from "./queues.js";
import { toSafeError } from "./safe-error.js";

export interface AnalyzeDeps extends ModelTaskDeps {
  model: ResolvedModel;
  categories?: readonly CategoryHint[];
  defaultPhoneCountry: string;
}

export type AnalyzeOutcome = "analyzed" | "needs_review" | "skipped";

/** Messages of the thread shown to the model besides the one it describes. */
const THREAD_CONTEXT = 5;
/** After this many failed runs, a message that the provider refuses is given up until `mailbox:retry`. */
export const MAX_REFUSED_RUNS = 3;
const MAX_SUMMARY = 600;
const MAX_ITEM = 300;
const MAX_ITEMS = 10;
/** Per sync. The rest follows with the next one. */
const BATCH = 500;

/** Describes one stored message with the configured model. Rejects only with a `SafeError`: try again. */
export async function analyzeMessage(deps: AnalyzeDeps, job: MessageJob): Promise<AnalyzeOutcome> {
  const { orgId, mailboxId } = job;
  try {
    const input = await withOrg(deps.db, orgId, async (tx) => {
      const email = await getReceivedEmail(tx, mailboxId, job.messageId);
      if (!email || (await hasInsight(tx, email.id))) return null;
      return { email, earlier: await listEarlier(tx, mailboxId, email, THREAD_CONTEXT) };
    });
    if (!input) return "skipped";

    const { email, earlier } = input;
    const key = { mailboxId, messageId: email.id };
    const store = (insight: EmailInsight | null) =>
      withOrg(deps.db, orgId, (tx) => insertInsight(tx, { ...key, model: deps.model.id }, insight));
    try {
      const output = await runModelTask(deps, { ...key, orgId, task: "analyze" }, deps.model, (options) =>
        analyzeEmail(deps.model, email, earlier, { ...options, categories: deps.categories ?? [] }),
      );
      await store(toInsight(output, deps.defaultPhoneCountry));
      return "analyzed";
    } catch (error) {
      if (!(await isHopeless(deps, orgId, email.id, error))) throw error;
      await store(null);
      return "needs_review";
    }
  } catch (error) {
    throw toSafeError(error);
  }
}

/** Only what is wrong with this message counts. A provider that is down gets asked again, however long it takes. */
async function isHopeless(deps: AnalyzeDeps, orgId: string, messageId: string, error: unknown): Promise<boolean> {
  const { code } = toSafeError(error);
  // The task has already asked twice.
  if (code === "llm_invalid_output") return true;
  if (code !== "llm_refused") return false;
  return (await withOrg(deps.db, orgId, (tx) => countFailedRuns(tx, messageId, "analyze"))) >= MAX_REFUSED_RUNS;
}

function toInsight(output: InsightOutput, country: string): EmailInsight {
  const text = (value: string, max: number) => truncateSanitized(checkGenerated(value.trim(), country), max);
  return {
    category: output.category,
    priority: output.priority as Priority,
    summary: text(output.summary, MAX_SUMMARY),
    actionItems: output.actionItems.slice(0, MAX_ITEMS).map((item) => text(item, MAX_ITEM)),
    deadlines: output.deadlines
      .slice(0, MAX_ITEMS)
      .map(({ what, when }) => ({ what: text(what, MAX_ITEM), when: text(when, MAX_ITEM) })),
    needsReply: output.needsReply,
    confidence: output.confidence,
  };
}

/** Queues every message without an insight, so none is lost when Redis or the provider was away. */
export async function queueUnanalyzed(
  db: ModelTaskDeps["db"],
  enqueue: (jobs: MessageJob[]) => Promise<void>,
  { orgId, mailboxId }: MailboxRef,
): Promise<void> {
  const ids = await withOrg(db, orgId, (tx) => listUnanalyzed(tx, mailboxId, BATCH));
  if (ids.length > 0) await enqueue(ids.map((messageId) => ({ orgId, mailboxId, messageId })));
}
