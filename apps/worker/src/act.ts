import { composeMessage, type ReplyHeaders } from "@eei/connectors";
import { CATEGORY_NAMES, type Category, type EntityType, type OrgSettings, type Priority } from "@eei/core";
import {
  type ActionInput,
  countFailedRuns,
  getActionInput,
  getReceivedEmail,
  hasOwnerReply,
  listEarlier,
  listUnacted,
  loadTokens,
  type MailboxRef,
  saveAction,
  type StoredEmail,
  withOrg,
} from "@eei/db";
import { draftReply, type ResolvedModel } from "@eei/llm";
import { checkGenerated, rehydrate } from "@eei/pii";
import { type AccessDeps, type OpenedMailbox, openActiveMailbox, withGmail } from "./mailbox-access.js";
import { type ModelTaskDeps, runModelTask } from "./model-task.js";
import type { MessageJob } from "./queues.js";
import { toSafeError } from "./safe-error.js";

export interface ActDeps extends AccessDeps, ModelTaskDeps {
  /** Absent: no replies are drafted. */
  draftModel?: ResolvedModel | undefined;
  defaultPhoneCountry: string;
  now(): Date;
}

export type ActOutcome = "done" | "drafted" | "skipped";

const BATCH = 500;
const THREAD_CONTEXT = 5;
const MAX_REFUSED_RUNS = 3;
/** A reply to older mail is hardly wanted any more, for example after connecting a mailbox. */
const MAX_DRAFT_AGE_MS = 7 * 24 * 3_600_000;
/** Stay tokens in a draft: a stranger's mail could ask the model to repeat them. */
const NEVER_IN_DRAFTS: readonly EntityType[] = ["IBAN", "CARD", "ACCOUNT", "GOV_ID", "DATE_OF_BIRTH"];

/** The rest needs no label of its own. */
const PRIORITY_LABELS: Partial<Record<Priority, string>> = { 1: "Today", 2: "This week" };

/** Undefined for a category that the org has removed since. */
const categoryName = (category: Category, settings: OrgSettings): string | undefined =>
  settings.categories.find((c) => c.id === category)?.name ??
  (Object.hasOwn(CATEGORY_NAMES, category) ? CATEGORY_NAMES[category as keyof typeof CATEGORY_NAMES] : undefined);

export function labelNames(input: ActionInput, settings: OrgSettings): string[] {
  return [
    input.needsReview && "Needs review",
    input.category && categoryName(input.category, settings),
    input.priority && PRIORITY_LABELS[input.priority],
    input.needsReply && "Needs reply",
  ]
    .filter((name) => typeof name === "string")
    .map((name) => `${settings.labelPrefix}/${name}`);
}

/** Labels one message in Gmail and drafts a reply if it needs one. Rejects only with a `SafeError`: try again. */
export async function actOnMessage(deps: ActDeps, job: MessageJob): Promise<ActOutcome> {
  try {
    const opened = await openActiveMailbox(deps, job);
    if (!opened?.mailbox.canModify) return "skipped";
    const input = await withOrg(deps.db, job.orgId, (tx) => getActionInput(tx, job.mailboxId, job.messageId));
    if (!input) return "skipped";
    const key = { mailboxId: job.mailboxId, messageId: input.messageId };
    const finish = () => withOrg(deps.db, job.orgId, (tx) => saveAction(tx, key, { finished: true }));

    if (opened.settings.labels && !(await applyLabels(deps, job, opened, input))) {
      await finish();
      return "skipped";
    }
    const drafted = opened.settings.drafts && (await draft(deps, job, opened, input));
    await finish();
    return drafted ? "drafted" : "done";
  } catch (error) {
    throw toSafeError(error);
  }
}

/** False when the message is no longer in Gmail. */
async function applyLabels(
  deps: ActDeps,
  job: MessageJob,
  { mailbox, settings }: { mailbox: OpenedMailbox["mailbox"]; settings: OrgSettings },
  input: ActionInput,
): Promise<boolean> {
  try {
    await withGmail(deps, job, mailbox, async (gmail) => {
      await gmail.addLabels(job.messageId, await gmail.ensureLabels(labelNames(input, settings)));
    });
    return true;
  } catch (error) {
    if (toSafeError(error).code === "not_found") return false;
    throw error;
  }
}

/** Whether a draft was made. */
async function draft(deps: ActDeps, job: MessageJob, opened: OpenedMailbox, input: ActionInput): Promise<boolean> {
  const { draftModel: model } = deps;
  const { orgId, mailboxId } = job;
  if (!model || !input.needsReply) return false;
  const key = { mailboxId, messageId: input.messageId };
  const save = (change: Parameters<typeof saveAction>[2]) => withOrg(deps.db, orgId, (tx) => saveAction(tx, key, change));
  const giveUp = async () => {
    await save({ draftStatus: "given_up" });
    return false;
  };
  if (input.draftStatus === "created") return true;
  if (input.draftStatus === "given_up") return false;
  // An earlier run asked Gmail and never learned the answer. A missing draft is better than two.
  if (input.draftStatus === "creating") return giveUp();

  const context = await withOrg(deps.db, orgId, async (tx) => {
    const email = await getReceivedEmail(tx, mailboxId, job.messageId);
    if (!email || deps.now().getTime() - email.receivedAt.getTime() > MAX_DRAFT_AGE_MS) return null;
    if (await hasOwnerReply(tx, mailboxId, email.threadId, email.receivedAt)) return null;
    return { email, earlier: await listEarlier(tx, mailboxId, email, THREAD_CONTEXT) };
  });
  if (!context) return false;

  const headers = await getHeaders(deps, job, opened);
  const to = headers?.replyTo ?? headers?.from;
  if (!headers || headers.isAutomatic || !to) return false;

  let body: string;
  try {
    body = await writeBody(deps, model, job, opened.dataKey, context);
  } catch (error) {
    const { code } = toSafeError(error);
    const isHopeless =
      code === "llm_invalid_output" ||
      (code === "llm_refused" &&
        (await withOrg(deps.db, orgId, (tx) => countFailedRuns(tx, input.messageId, "draft"))) >= MAX_REFUSED_RUNS);
    if (isHopeless) return giveUp();
    throw error;
  }

  const subject = headers.subject ?? "";
  const raw = composeMessage({
    to,
    subject: /^(re|r|rif):/i.test(subject) ? subject : `Re: ${subject}`.trim(),
    text: body,
    inReplyTo: headers.messageId,
    references: headers.references,
  });
  await save({ draftStatus: "creating" });
  try {
    const { draftId } = await withGmail(deps, job, opened.mailbox, (gmail) =>
      gmail.createDraft(context.email.threadId, raw),
    );
    await save({ draftStatus: "created", draftId });
    return true;
  } catch (error) {
    // Gmail said no, so there is no draft yet and asking again is safe.
    if (["rate_limited", "auth_revoked"].includes(toSafeError(error).code)) await save({ draftStatus: "none" });
    throw error;
  }
}

async function getHeaders(deps: ActDeps, job: MessageJob, opened: OpenedMailbox): Promise<ReplyHeaders | null> {
  try {
    return await withGmail(deps, job, opened.mailbox, (gmail) => gmail.getReplyHeaders(job.messageId));
  } catch (error) {
    if (toSafeError(error).code === "not_found") return null;
    throw error;
  }
}

/** The only place where real values meet a model's text. The result goes to the owner's mailbox and nowhere else. */
async function writeBody(
  deps: ActDeps,
  model: ResolvedModel,
  { orgId, mailboxId }: MessageJob,
  dataKey: Buffer,
  { email, earlier }: { email: StoredEmail; earlier: StoredEmail[] },
): Promise<string> {
  const answer = await runModelTask(deps, { orgId, mailboxId, messageId: email.id, task: "draft" }, model, (options) =>
    draftReply(model, email, earlier, options),
  );
  const tokens = await withOrg(deps.db, orgId, (tx) => loadTokens(tx, mailboxId, email.threadId, dataKey));
  return rehydrate(checkGenerated(answer.trim(), deps.defaultPhoneCountry), tokens, NEVER_IN_DRAFTS);
}

/** Queues every message whose labels or draft are still missing. */
export async function queueUnacted(
  deps: AccessDeps,
  enqueue: (jobs: MessageJob[]) => Promise<void>,
  { orgId, mailboxId }: MailboxRef,
): Promise<void> {
  const opened = await openActiveMailbox(deps, { orgId, mailboxId });
  if (!opened?.mailbox.canModify) return;
  const ids = await withOrg(deps.db, orgId, (tx) => listUnacted(tx, mailboxId, BATCH));
  if (ids.length > 0) await enqueue(ids.map((messageId) => ({ orgId, mailboxId, messageId })));
}
