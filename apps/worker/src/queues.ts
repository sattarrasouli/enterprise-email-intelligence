import type { MailboxRef } from "@eei/db";
import { Queue } from "bullmq";
import { z } from "zod";
import type { Logger } from "./log.js";
import { toSafeError } from "./safe-error.js";

/** Jobs carry IDs only: Redis never holds mail content. */
export type SyncJob = MailboxRef;
export type IngestJob = MailboxRef & { messageId: string };

export const SyncJobSchema = z.object({ orgId: z.uuid(), mailboxId: z.uuid() }) satisfies z.ZodType<SyncJob>;
export const IngestJobSchema = SyncJobSchema.extend({ messageId: z.string().min(1) }) satisfies z.ZodType<IngestJob>;

/** Must tolerate repeats: every sync queues all unfinished messages, also those whose job is still running. */
export type EnqueueIngest = (jobs: IngestJob[]) => Promise<void>;

export const INGEST_QUEUE = "ingest";
export const SYNC_QUEUE = "sync";
/** Starts every Redis key of the queues and workers. */
export const DEFAULT_PREFIX = "eei";

export interface Queues {
  sync: Queue<SyncJob>;
  ingest: Queue<IngestJob>;
  enqueueIngest: EnqueueIngest;
  close(): Promise<void>;
}

export function createQueues(redisUrl: string, logger: Logger, prefix = DEFAULT_PREFIX): Queues {
  const shared = { connection: { url: redisUrl }, prefix };
  // A finished job that stays in Redis keeps its ID taken, so the same work could never be queued again.
  const removed = { removeOnComplete: true, removeOnFail: true };

  const sync = new Queue<SyncJob>(SYNC_QUEUE, { ...shared, defaultJobOptions: removed });
  const ingest = new Queue<IngestJob>(INGEST_QUEUE, {
    ...shared,
    defaultJobOptions: { ...removed, attempts: 5, backoff: { type: "exponential", delay: 5000 } },
  });
  // Without a listener a lost connection crashes the process. Queue calls still reject.
  for (const queue of [sync, ingest]) {
    queue.on("error", (error) => logger.error({ job: queue.name, outcome: "queue_error", code: toSafeError(error).code }));
  }

  return {
    sync,
    ingest,
    async enqueueIngest(jobs) {
      await ingest.addBulk(
        jobs.map(({ orgId, mailboxId, messageId }) => ({
          name: INGEST_QUEUE,
          data: { orgId, mailboxId, messageId },
          // BullMQ ignores a job whose ID is taken, and rejects IDs that are integers or contain ":".
          opts: { jobId: `${mailboxId}-${messageId}` },
        })),
      );
    },
    async close() {
      await Promise.all([sync.close(), ingest.close()]);
    },
  };
}
