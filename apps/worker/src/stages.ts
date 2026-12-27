import type { AppConfig } from "@eei/core";
import type { Db, MailboxRef } from "@eei/db";
import type { ModelRegistry, ResolvedModel } from "@eei/llm";
import { analyzeMessage, queueUnanalyzed } from "./analyze.js";
import type { Logger } from "./log.js";
import { startMessageWorker } from "./message-worker.js";
import { ANALYZE_QUEUE, type MessageJob, type Queues } from "./queues.js";
import { toSafeError } from "./safe-error.js";

export interface StagesOptions {
  db: Db;
  config: Pick<AppConfig, "llm" | "pii">;
  models: StageModels;
  queues: Queues;
  redisUrl: string;
  prefix: string;
  logger: Logger;
}

export interface StageModels {
  analyze?: ResolvedModel;
}

/** Everything that happens to a message after it was stored. */
export interface Stages {
  onStored(job: MessageJob): void;
  onSynced(ref: MailboxRef): void;
  close(): Promise<void>;
}

/** Resolves the configured models now, so a wrong setting stops the start. */
export function resolveModels(registry: ModelRegistry, llm: AppConfig["llm"]): StageModels {
  return { ...(llm.analyze !== undefined && { analyze: registry.resolve(llm.analyze) }) };
}

/** Models are mostly waited for, so several messages can be on their way at once. */
const CONCURRENCY = 4;

export function startStages({ db, config, models, queues, redisUrl, prefix, logger }: StagesOptions): Stages {
  const { llm, pii } = config;
  const shared = { redisUrl, prefix, logger, concurrency: CONCURRENCY };
  const work = new Set<Promise<void>>();

  /** Best effort: what fails here is found in the database after the next sync. */
  function inBackground(job: string, mailboxId: string, task: Promise<void>): void {
    const done = task
      .catch((error: unknown) => logger.warn({ job, mailboxId, outcome: "queue_failed", code: toSafeError(error).code }))
      .finally(() => work.delete(done));
    work.add(done);
  }

  const { analyze } = models;
  const analyzeWorker =
    analyze &&
    startMessageWorker({
      ...shared,
      queueName: ANALYZE_QUEUE,
      run: (job) =>
        analyzeMessage(
          {
            db,
            model: analyze,
            prices: llm.prices,
            timeoutMs: llm.timeoutMs,
            defaultPhoneCountry: pii.defaultPhoneCountry,
          },
          job,
        ),
    });

  return {
    onStored(job) {
      if (analyze) inBackground(ANALYZE_QUEUE, job.mailboxId, queues.enqueueAnalyze([job]));
    },
    onSynced(ref) {
      if (analyze) inBackground(ANALYZE_QUEUE, ref.mailboxId, queueUnanalyzed(db, queues.enqueueAnalyze, ref));
    },
    async close() {
      await analyzeWorker?.close();
      await Promise.all(work);
    },
  };
}
