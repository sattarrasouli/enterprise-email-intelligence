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
/** setInterval turns anything longer into 1 ms. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** Runs a tick now and then every `everyMs`, replacing the schedule an earlier start left in Redis. */
export async function scheduleSyncs(queue: Queue<SyncJob>, everyMs: number): Promise<void> {
  // BullMQ runs only a new schedule at once; an existing one keeps its next time.
  await queue.removeJobScheduler(TICK);
  await queue.upsertJobScheduler(TICK, { every: everyMs }, { name: TICK });
}

/** Schedules the syncs again if Redis lost any part of the schedule. True if it had to. */
export async function ensureSchedule(
  queue: Queue<SyncJob>,
  everyMs: number,
  isCancelled = () => false,
): Promise<boolean> {
  // A healthy schedule is only read: scheduling again would run a tick now and move the later ones.
  if ((await isHealthy(queue, everyMs)) || isCancelled()) return false;
  await scheduleSyncs(queue, everyMs);
  return true;
}

async function isHealthy(queue: Queue<SyncJob>, everyMs: number): Promise<boolean> {
  const nextTick = async () => {
    const schedule = await queue.getJobScheduler(TICK);
    return schedule?.every === everyMs ? schedule.next : undefined;
  };
  const next = await nextTick();
  if (!next) return false;
  // Each tick creates the one after it, so without its next job the schedule never continues.
  const jobId = `repeat:${TICK}:${next}`;
  if ((await queue.getJob(jobId)) && (await queue.getJobState(jobId)) !== "unknown") return true;
  // Or the tick has just run. Then the schedule moved on before the job was removed.
  const later = await nextTick();
  return later !== undefined && later !== next;
}

/** Calls `ensureSchedule` every `everyMs`. After `stop()` nothing is scheduled any more. */
export function watchSchedule(queue: Queue<SyncJob>, everyMs: number, logger: Logger): { stop(): Promise<void> } {
  let stopped = false;
  let running: Promise<void> | undefined;

  async function check(): Promise<void> {
    try {
      const restored = await ensureSchedule(queue, everyMs, () => stopped);
      if (restored) logger.warn({ job: JOB, outcome: "schedule_restored" });
    } catch (error) {
      logger.error({ job: JOB, outcome: "schedule_check_failed", code: toSafeError(error).code });
    }
  }

  const timer = setInterval(
    () => {
      // While Redis is away a check can take longer than the interval.
      running ??= check().finally(() => (running = undefined));
    },
    Math.min(everyMs, MAX_TIMER_MS),
  );
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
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
