import { listActiveMailboxes } from "@eei/db";
import { type Queue, Worker } from "bullmq";
import type { Logger } from "./log.js";
import { SYNC_QUEUE, type SyncJob, SyncJobSchema } from "./queues.js";
import { toSafeError } from "./safe-error.js";
import { type SyncDeps, syncMailbox } from "./sync.js";

const JOB = "sync";
/** Names the schedule and its jobs, which queue one sync per active mailbox. */
const TICK = "tick";
/** Enough that a slow mailbox does not hold up the others; syncs mostly wait for Gmail. */
const CONCURRENCY = 5;

/** Runs a tick now and then every `everyMs`, replacing the schedule an earlier start left in Redis. */
export async function scheduleSyncs(queue: Queue<SyncJob>, everyMs: number): Promise<void> {
  // BullMQ runs only a new schedule at once; an existing one keeps its next time.
  await queue.removeJobScheduler(TICK);
  await queue.upsertJobScheduler(TICK, { every: everyMs }, { name: TICK });
}

export interface SyncWorkerOptions extends SyncDeps {
  queue: Queue<SyncJob>;
  redisUrl: string;
  /** Must match the prefix given to `createQueues`. */
  prefix: string;
  logger: Logger;
}

/** Runs ticks and syncs until closed. A failed job is not retried: the next tick covers it. */
export function startSyncWorker(options: SyncWorkerOptions): { close(): Promise<void> } {
  const { queue, redisUrl, prefix, logger, ...deps } = options;

  async function tick(): Promise<void> {
    const refs = await listActiveMailboxes(deps.db);
    await queue.addBulk(
      refs.map((ref) => ({
        name: JOB,
        data: ref,
        // Ignored while the mailbox's previous sync is waiting or running, so its syncs never overlap.
        opts: { jobId: `sync-${ref.mailboxId}` },
      })),
    );
  }

  const worker = new Worker<SyncJob, void>(
    SYNC_QUEUE,
    async (job) => {
      const startedAt = Date.now();
      try {
        if (job.name === TICK) return await tick();
        const ref = SyncJobSchema.parse(job.data);
        const { mode, queued } = await syncMailbox(deps, ref);
        logger.info({ job: JOB, mailboxId: ref.mailboxId, outcome: mode, count: queued, ms: Date.now() - startedAt });
      } catch (error) {
        throw toSafeError(error);
      }
    },
    {
      connection: { url: redisUrl },
      prefix,
      concurrency: CONCURRENCY,
      // As for ingest, which shares this process: NER delays lock renewal.
      lockDuration: 120_000,
    },
  );

  worker.on("failed", (job, error) => {
    const mailboxId = SyncJobSchema.safeParse(job?.data).data?.mailboxId;
    logger.warn({ job: JOB, ...(mailboxId && { mailboxId }), outcome: "failed", code: toSafeError(error).code });
  });
  // Without a listener a lost Redis connection crashes the process.
  worker.on("error", (error) => logger.error({ job: JOB, outcome: "worker_error", code: toSafeError(error).code }));

  return { close: () => worker.close() };
}
