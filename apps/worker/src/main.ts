import {
  createGmailClient,
  type GmailClient,
  openSubscription,
  type PullSubscription,
  subscriptionErrorCode,
} from "@eei/connectors";
import { type Db, findMailboxByEmail } from "@eei/db";
import { createRegistry } from "@eei/llm";
import { createSanitizer, type Detector } from "@eei/pii";
import { loadWorkerConfig, type WorkerConfig } from "./config.js";
import { createDetectors, probeDetectors, probeLimits } from "./detectors.js";
import { startIngestWorker } from "./ingest-worker.js";
import { createLogger, type Logger } from "./log.js";
import { createWatches, startPush } from "./push.js";
import { createQueues, DEFAULT_PREFIX } from "./queues.js";
import { startRetention } from "./retention.js";
import type { StageModels } from "./choices.js";
import { createSorter } from "./sort.js";
import { resolveModels, startStages } from "./stages.js";
import { startTracing } from "./tracing.js";
import { describeError, openDatabase, UserError } from "./startup.js";
import { scheduleSyncs, startSyncWorker, type SyncWorker, watchSchedule } from "./sync-worker.js";
import { withTimeout } from "./timeout.js";

const REDIS_TIMEOUT_MS = 10_000;
/** Closing waits for Redis without limit. Giving up is safe: unfinished messages stay pending in Postgres. */
const STOP_TIMEOUT_MS = 120_000;

export interface WorkerOverrides {
  detectors?: Detector[];
  /** Replaces the configured models. */
  models?: StageModels;
  clientFor?(refreshToken: string): GmailClient;
  /** The clock that digests and drafts go by. */
  now?(): Date;
  /** Keeps the queues of parallel tests apart. */
  prefix?: string;
  logger?: Logger;
  /** Called only if Pub/Sub is configured. */
  openSubscription?(name: string): Promise<PullSubscription>;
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
  const models = overrides.models ?? resolveModels(registry, config.llm);
  const detectors = overrides.detectors ?? createDetectors(config, registry);
  await probeDetectors(detectors, probeLimits(config));

  const db = await openDatabase(config.databaseUrl);
  const queues = createQueues(redisUrl, logger, prefix);
  try {
    await withinRedisTimeout(scheduleSyncs(queues.sync, config.syncIntervalMs));
  } catch (error) {
    await closeAll([() => queues.close(), () => db.close()]);
    throw error;
  }

  const shared = { db, masterKey, clientFor, redisUrl, prefix, logger };
  const now = () => new Date();
  const stages = startStages({ ...shared, config, models, queues, now: overrides.now ?? now });
  const watches = config.pubsub && createWatches({ ...shared, topic: config.pubsub.topic, now });
  const sync = startSyncWorker({
    ...shared,
    queue: queues.sync,
    enqueue: queues.enqueueIngest,
    backfillDays: config.backfillDays,
    now,
    onSynced: (ref) => {
      watches?.ensure(ref);
      stages.onSynced(ref);
    },
  });
  const schedule = watchSchedule(queues.sync, config.syncIntervalMs, logger);
  const ingest = startIngestWorker({
    ...shared,
    sanitizer: createSanitizer(detectors, config.pii),
    sort: createSorter({
      db,
      models,
      prices: config.llm.prices,
      timeoutMs: config.llm.timeoutMs,
      defaultPhoneCountry: config.pii.defaultPhoneCountry,
    }),
    concurrency: config.ingestConcurrency,
    onStored: stages.onStored,
  });

  const retention = startRetention(db, logger);

  const open = overrides.openSubscription ?? openSubscription;
  const { pubsub } = config;
  const push = pubsub && (await openPush(() => open(pubsub.subscription), db, sync, logger));

  let stopped: Promise<void> | undefined;
  return {
    // Only a running sync worker creates the next tick, so closing it also stops the schedule. The entry
    // in Redis stays: removing it could end the schedule of a worker that has already replaced this one.
    stop: () =>
      (stopped ??= closeAll([
        // First, so that no notification queues a sync from here on.
        async () => push?.stop(),
        // The first call ends the checks at once; the queue must stay open for one in progress.
        () => Promise.all([retention.stop(), schedule.stop(), watches?.stop(), sync.close(), ingest.close()]),
        // After the stages that queue work for it.
        () => stages.close(),
        () => queues.close(),
        () => db.close(),
      ])),
  };
}

/** Notifications only make syncs start sooner, so without them the worker still runs. */
async function openPush(
  open: () => Promise<PullSubscription>,
  db: Db,
  sync: SyncWorker,
  logger: Logger,
): Promise<{ stop(): Promise<void> } | undefined> {
  try {
    return startPush({
      subscription: await open(),
      mailboxIdFor: (email) => findMailboxByEmail(db, email),
      enqueueSync: sync.requestSync,
      logger,
    });
  } catch (error) {
    logger.error({ job: "push", outcome: "subscription_error", code: subscriptionErrorCode(error) });
    return undefined;
  }
}

/** Runs the steps in order, and all of them even if one fails. */
async function closeAll(steps: (() => Promise<unknown>)[]): Promise<void> {
  const errors: unknown[] = [];
  for (const step of steps) await step().catch((error: unknown) => errors.push(error));
  if (errors.length > 0) throw errors[0];
}

/** Redis calls wait for a connection without limit, which would look like a start that hangs. */
async function withinRedisTimeout(work: Promise<void>): Promise<void> {
  try {
    await withTimeout(work, REDIS_TIMEOUT_MS);
  } catch {
    throw new UserError("Redis cannot be used. Check REDIS_URL and that Redis is running.");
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
    const config = loadWorkerConfig(process.env);
    const tracing = config.tracing ? startTracing() : undefined;
    const worker = await startWorker(config, { logger });
    let stopping = false;
    const shutDown = () => {
      if (stopping) return;
      stopping = true;
      logger.info({ job: "worker", outcome: "stopping" });
      setTimeout(() => {
        logger.error({ job: "worker", outcome: "stop_timeout" });
        process.exit(1);
      }, STOP_TIMEOUT_MS);
      worker.stop().finally(() => tracing?.stop()).then(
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
