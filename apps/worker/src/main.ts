import { createGmailClient, type GmailClient } from "@eei/connectors";
import { createRegistry } from "@eei/llm";
import { createSanitizer, type Detector } from "@eei/pii";
import { loadWorkerConfig, type WorkerConfig } from "./config.js";
import { createDetectors, probeDetectors, probeTimeoutMs } from "./detectors.js";
import { startIngestWorker } from "./ingest-worker.js";
import { createLogger, type Logger } from "./log.js";
import { createQueues, DEFAULT_PREFIX } from "./queues.js";
import { describeError, openDatabase, UserError } from "./startup.js";
import { scheduleSyncs, startSyncWorker, watchSchedule } from "./sync-worker.js";

const REDIS_TIMEOUT_MS = 10_000;
/** Closing waits for Redis without limit. Giving up is safe: unfinished messages stay pending in Postgres. */
const STOP_TIMEOUT_MS = 120_000;

export interface WorkerOverrides {
  detectors?: Detector[];
  clientFor?(refreshToken: string): GmailClient;
  /** Keeps the queues of parallel tests apart. */
  prefix?: string;
  logger?: Logger;
}

/** Checks everything it needs, then syncs and ingests until stopped. Rejects with nothing left open. */
export async function startWorker(
  config: WorkerConfig,
  overrides: WorkerOverrides = {},
): Promise<{ stop(): Promise<void> }> {
  const { redisUrl, google } = config;
  const { masterKey } = config.vault;
  const prefix = overrides.prefix ?? DEFAULT_PREFIX;
  const logger = overrides.logger ?? createLogger();
  const clientFor = overrides.clientFor ?? ((refreshToken: string) => createGmailClient({ ...google, refreshToken }));

  // Before any connection: raw mail must never reach a cloud model.
  const registry = createRegistry(config);
  registry.assertSanitizeIsLocal();
  const detectors = overrides.detectors ?? createDetectors(config, registry);
  await probeDetectors(detectors, probeTimeoutMs(config));

  const db = await openDatabase(config.databaseUrl);
  const queues = createQueues(redisUrl, logger, prefix);
  try {
    await withinRedisTimeout(scheduleSyncs(queues.sync, config.syncIntervalMs));
  } catch (error) {
    await closeAll([() => queues.close(), () => db.close()]);
    throw error;
  }

  const shared = { db, masterKey, clientFor, redisUrl, prefix, logger };
  const sync = startSyncWorker({
    ...shared,
    queue: queues.sync,
    enqueue: queues.enqueueIngest,
    backfillDays: config.backfillDays,
    now: () => new Date(),
  });
  const schedule = watchSchedule(queues.sync, config.syncIntervalMs, logger);
  const ingest = startIngestWorker({
    ...shared,
    sanitizer: createSanitizer(detectors, config.pii),
    concurrency: config.ingestConcurrency,
  });

  let stopped: Promise<void> | undefined;
  return {
    // Only a running sync worker creates the next tick, so closing it also stops the schedule. The entry
    // in Redis stays: removing it could end the schedule of a worker that has already replaced this one.
    stop: () =>
      (stopped ??= closeAll([
        // The first call ends the checks at once; the queue must stay open for one in progress.
        () => Promise.all([schedule.stop(), sync.close(), ingest.close()]),
        () => queues.close(),
        () => db.close(),
      ])),
  };
}

/** Runs the steps in order, and all of them even if one fails. */
async function closeAll(steps: (() => Promise<unknown>)[]): Promise<void> {
  const errors: unknown[] = [];
  for (const step of steps) await step().catch((error: unknown) => errors.push(error));
  if (errors.length > 0) throw errors[0];
}

/** Redis calls wait for a connection without limit, which would look like a start that hangs. */
async function withinRedisTimeout(work: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(reject, REDIS_TIMEOUT_MS);
  });
  try {
    await Promise.race([work, timedOut]);
  } catch {
    throw new UserError("Redis cannot be used. Check REDIS_URL and that Redis is running.");
  } finally {
    clearTimeout(timer);
  }
}

async function run(): Promise<void> {
  const logger = createLogger();
  // Node would print the whole error, which may quote mail content or secrets.
  process.on("uncaughtException", () => {
    logger.error({ job: "worker", outcome: "crashed", code: "internal" });
    process.exit(1);
  });

  try {
    const worker = await startWorker(loadWorkerConfig(process.env), { logger });
    let stopping = false;
    const shutDown = () => {
      if (stopping) return;
      stopping = true;
      logger.info({ job: "worker", outcome: "stopping" });
      setTimeout(() => {
        logger.error({ job: "worker", outcome: "stop_timeout" });
        process.exit(1);
      }, STOP_TIMEOUT_MS);
      worker.stop().then(
        () => process.exit(0),
        () => process.exit(1),
      );
    };
    process.on("SIGINT", shutDown);
    process.on("SIGTERM", shutDown);
    logger.info({ job: "worker", outcome: "started" });
  } catch (error) {
    console.error(`error: ${describeError(error)}`);
    process.exit(1);
  }
}

if (import.meta.main) await run();
