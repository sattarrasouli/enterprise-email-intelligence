import { listActiveMailboxes, type MailboxRef } from "@eei/db";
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
  /** Called after every sync that did not fail. Must not throw. */
  onSynced?: ((ref: MailboxRef) => void) | undefined;
}

export interface SyncWorker {
  /** Queues a sync of one mailbox that starts after this call, also if one is running now. */
  requestSync(ref: MailboxRef): Promise<void>;
  close(): Promise<void>;
}

/** The ID is taken while the mailbox's previous sync is waiting or running, so its syncs never overlap. */
const syncJob = (ref: MailboxRef) => ({ name: JOB, data: ref, opts: { jobId: `sync-${ref.mailboxId}` } });

/** Runs ticks and syncs until closed. A failed job is not retried: the next tick covers it. */
export function startSyncWorker(options: SyncWorkerOptions): SyncWorker {
  const { queue, redisUrl, prefix, logger, onSynced, ...deps } = options;
  /** Mailboxes with a request that no sync has started for. Lost in a crash, but every start syncs at once. */
  const requested = new Set<string>();
  let closing = false;

  async function tick(): Promise<void> {
    const refs = await listActiveMailboxes(deps.db);
    await queue.addBulk(refs.map(syncJob));
  }

  async function addSync(ref: MailboxRef): Promise<void> {
    const { name, data, opts } = syncJob(ref);
    await queue.add(name, data, opts);
  }

  /** BullMQ drops a job added while its ID is taken, so a request made during a sync is queued after it. */
  function queueRequested(data: unknown): void {
    const ref = SyncJobSchema.safeParse(data).data;
    if (!ref || closing || !requested.has(ref.mailboxId)) return;
    // If this fails, the next tick covers it.
    addSync(ref).catch((error: unknown) =>
      logger.warn({ job: JOB, mailboxId: ref.mailboxId, outcome: "request_failed", code: toSafeError(error).code }),
    );
  }

  const worker = new Worker<SyncJob, void>(
    SYNC_QUEUE,
    async (job) => {
      const startedAt = Date.now();
      try {
        if (job.name === TICK) return await tick();
        const ref = SyncJobSchema.parse(job.data);
        requested.delete(ref.mailboxId);
        const { mode, queued } = await syncMailbox(deps, ref);
        logger.info({ job: JOB, mailboxId: ref.mailboxId, outcome: mode, count: queued, ms: Date.now() - startedAt });
        onSynced?.(ref);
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

  // Both events come after the job has left Redis, so its ID is free again.
  worker.on("completed", (job) => queueRequested(job.data));
  worker.on("failed", (job, error) => {
    queueRequested(job?.data);
    const mailboxId = SyncJobSchema.safeParse(job?.data).data?.mailboxId;
    logger.warn({ job: JOB, ...(mailboxId && { mailboxId }), outcome: "failed", code: toSafeError(error).code });
  });
  // Without a listener a lost Redis connection crashes the process.
  worker.on("error", (error) => logger.error({ job: JOB, outcome: "worker_error", code: toSafeError(error).code }));

  return {
    async requestSync(ref) {
      // Before adding: the running sync may end at any moment.
      requested.add(ref.mailboxId);
      await addSync(ref);
    },
    close() {
      closing = true;
      return worker.close();
    },
  };
}
