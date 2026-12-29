import type { GmailClient } from "@eei/connectors";
import type { AppConfig } from "@eei/core";
import type { Db, MailboxRef } from "@eei/db";
import { type OrgChoices, readChoices, type StageModels } from "./choices.js";
import type { ModelRegistry } from "@eei/llm";
import { actOnMessage, queueUnacted } from "./act.js";
import { analyzeMessage, queueUnanalyzed } from "./analyze.js";
import { runDigest } from "./digest.js";
import type { Logger } from "./log.js";
import { startMessageWorker } from "./message-worker.js";
import { ACT_QUEUE, ANALYZE_QUEUE, type MessageJob, type Queues } from "./queues.js";
import { toSafeError } from "./safe-error.js";

export interface StagesOptions {
  db: Db;
  masterKey: Buffer;
  clientFor(refreshToken: string): GmailClient;
  config: Pick<AppConfig, "llm" | "pii"> & { gmailActions: boolean };
  models: StageModels;
  queues: Queues;
  redisUrl: string;
  prefix: string;
  logger: Logger;
  now(): Date;
}

/** Everything that happens to a message after it was stored. */
export interface Stages {
  onStored(job: MessageJob): void;
  onSynced(ref: MailboxRef): void;
  close(): Promise<void>;
}

/** Resolves the configured models now, so a wrong setting stops the start. */
export function resolveModels(registry: ModelRegistry, llm: AppConfig["llm"]): StageModels {
  return {
    ...(llm.analyze !== undefined && { analyze: registry.resolve(llm.analyze) }),
    ...(llm.draft !== undefined && { draft: registry.resolve(llm.draft) }),
    choices: llm.choices.map((id) => registry.resolve(id)),
  };
}

/** Models are mostly waited for, so several messages can be on their way at once. */
const CONCURRENCY = 4;

export function startStages(options: StagesOptions): Stages {
  const { db, masterKey, clientFor, config, models, queues, redisUrl, prefix, logger, now } = options;
  const { llm, pii } = config;
  const shared = { redisUrl, prefix, logger, concurrency: CONCURRENCY };
  const work = new Set<Promise<void>>();

  /** Best effort: what fails here is found in the database after the next sync. */
  function inBackground(job: string, mailboxId: string, task: Promise<void>): void {
    const done = task
      .catch((error: unknown) => logger.warn({ job, mailboxId, outcome: job === "digest" ? "failed" : "queue_failed", code: toSafeError(error).code }))
      .finally(() => work.delete(done));
    work.add(done);
  }

  const { analyze } = models;
  const taskDeps = {
    db,
    masterKey,
    clientFor,
    now,
    prices: llm.prices,
    timeoutMs: llm.timeoutMs,
    defaultPhoneCountry: pii.defaultPhoneCountry,
  };
  const choicesOf = (orgId: string): Promise<OrgChoices> => readChoices(db, orgId, models, pii.defaultPhoneCountry);
  // Acting follows from the insights, so without a model for them there is nothing to do.
  const acts = config.gmailActions && analyze !== undefined;
  const actWorker =
    acts &&
    startMessageWorker({
      ...shared,
      queueName: ACT_QUEUE,
      run: async (job) => actOnMessage({ ...taskDeps, draftModel: (await choicesOf(job.orgId)).draft }, job),
    });

  /** Mailboxes whose digest is being written, which can take longer than a sync interval. */
  const digesting = new Set<string>();
  async function digest(ref: MailboxRef): Promise<void> {
    const { mailboxId } = ref;
    if (digesting.has(mailboxId)) return;
    digesting.add(mailboxId);
    try {
      const { analyze: reader, draft: writer, categories } = await choicesOf(ref.orgId);
      const outcome = await runDigest({ ...taskDeps, model: writer ?? reader, categories, deliver: acts }, ref);
      if (outcome !== "not_due") logger.info({ job: "digest", mailboxId, outcome });
    } finally {
      digesting.delete(mailboxId);
    }
  }

  const analyzeWorker =
    analyze &&
    startMessageWorker({
      ...shared,
      queueName: ANALYZE_QUEUE,
      run: async (job) => {
        const { analyze: model = analyze, categories } = await choicesOf(job.orgId);
        return analyzeMessage({ ...taskDeps, model, categories }, job);
      },
      onDone: (job, outcome) => {
        if (acts && outcome !== "skipped") inBackground(ACT_QUEUE, job.mailboxId, queues.enqueueAct([job]));
      },
    });

  return {
    onStored(job) {
      if (analyze) inBackground(ANALYZE_QUEUE, job.mailboxId, queues.enqueueAnalyze([job]));
    },
    onSynced(ref) {
      if (analyze) inBackground(ANALYZE_QUEUE, ref.mailboxId, queueUnanalyzed(db, queues.enqueueAnalyze, ref));
      if (acts) inBackground(ACT_QUEUE, ref.mailboxId, queueUnacted(taskDeps, queues.enqueueAct, ref));
      if (analyze) inBackground("digest", ref.mailboxId, digest(ref));
    },
    async close() {
      await analyzeWorker?.close();
      if (actWorker) await actWorker.close();
      await Promise.all(work);
    },
  };
}
