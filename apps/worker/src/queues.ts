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

/** A stored message for a later stage. */
export type MessageJob = IngestJob;

/** Must tolerate repeats: every sync queues all unfinished messages, also those whose job is still running. */
export type EnqueueIngest = (jobs: IngestJob[]) => Promise<void>;

export const INGEST_QUEUE = "ingest";
export const SYNC_QUEUE = "sync";
export const ANALYZE_QUEUE = "analyze";
export const ACT_QUEUE = "act";
/** Starts every Redis key of the queues and workers. */
export const DEFAULT_PREFIX = "eei";

export interface Queues {
  sync: Queue<SyncJob>;
  ingest: Queue<IngestJob>;
  analyze: Queue<MessageJob>;
  act: Queue<MessageJob>;
  enqueueIngest: EnqueueIngest;
  /** Tolerates repeats, as `enqueueIngest` does. */
  enqueueAnalyze(jobs: MessageJob[]): Promise<void>;
  /** Tolerates repeats, as `enqueueIngest` does. */
  enqueueAct(jobs: MessageJob[]): Promise<void>;
  close(): Promise<void>;
}

export function createQueues(redisUrl: string, logger: Logger, prefix = DEFAULT_PREFIX): Queues {
  const shared = { connection: { url: redisUrl }, prefix };
  // A finished job that stays in Redis keeps its ID taken, so the same work could never be queued again.
  const removed = { removeOnComplete: true, removeOnFail: true };

  const sync = new Queue<SyncJob>(SYNC_QUEUE, { ...shared, defaultJobOptions: removed });
  const messageQueue = (name: string, attempts: number) =>
    new Queue<MessageJob>(name, {
      ...shared,
      defaultJobOptions: { ...removed, attempts, backoff: { type: "exponential", delay: 5000 } },
    });
  const ingest = messageQueue(INGEST_QUEUE, 5);
  // Every sync queues what is still open, so few attempts are enough.
  const analyze = messageQueue(ANALYZE_QUEUE, 2);
  const act = messageQueue(ACT_QUEUE, 2);
  const all = [sync, ingest, analyze, act];
  // Without a listener a lost connection crashes the process. Queue calls still reject.
  for (const queue of all) {
    queue.on("error", (error) => logger.error({ job: queue.name, outcome: "queue_error", code: toSafeError(error).code }));
  }

  return {
    sync,
    ingest,
    analyze,
    act,
    enqueueIngest: addTo(ingest),
    enqueueAnalyze: addTo(analyze),
    enqueueAct: addTo(act),
    async close() {
      await Promise.all(all.map((queue) => queue.close()));
    },
  };
}

const addTo = (queue: Queue<MessageJob>) => async (jobs: MessageJob[]) => {
  await queue.addBulk(
    jobs.map(({ orgId, mailboxId, messageId }) => ({
      name: queue.name,
      data: { orgId, mailboxId, messageId },
      // BullMQ ignores a job whose ID is taken, and rejects IDs that are integers or contain ":".
      opts: { jobId: `${mailboxId}-${messageId}` },
    })),
  );
};
