import { type AppConfig, ConfigError, loadConfig } from "@eei/core";
import { z } from "zod";

export interface WorkerConfig extends AppConfig {
  databaseUrl: string;
  redisUrl: string;
  google: { clientId: string; clientSecret: string };
  /** Days of mail from before connecting to read; 0 reads none. */
  backfillDays: number;
  syncIntervalMs: number;
  ingestConcurrency: number;
  /** Label mail, draft replies and insert the digest. Mailboxes connected while this is off can only be read. */
  gmailActions: boolean;
  /** Send traces to the OpenTelemetry endpoint, which the exporter reads from the environment itself. */
  tracing?: true;
  /** Absent when mailboxes are only polled. */
  pubsub?: { topic: string; subscription: string };
}

const positiveInt = z.coerce.number().int().positive();

const WorkerEnvSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  GOOGLE_CLIENT_ID: z.string(),
  GOOGLE_CLIENT_SECRET: z.string(),
  BACKFILL_DAYS: z.coerce.number().int().nonnegative().default(7),
  SYNC_INTERVAL_MS: positiveInt.default(120_000),
  INGEST_CONCURRENCY: positiveInt.default(2),
  GMAIL_ACTIONS: z.enum(["on", "off"]).default("off"),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
  PUBSUB_TOPIC: z.string().optional(),
  PUBSUB_SUBSCRIPTION: z.string().optional(),
});

/**
 * `loadConfig` plus the settings only the worker needs. Throws a ConfigError naming every
 * invalid variable of both; values never appear in it.
 */
export function loadWorkerConfig(env: Record<string, string | undefined>): WorkerConfig {
  const invalid = new Set<string>();

  let app: AppConfig | undefined;
  try {
    app = loadConfig(env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    for (const key of error.keys) invalid.add(key);
  }

  // As in loadConfig, an empty variable counts as unset.
  const parsed = WorkerEnvSchema.safeParse(Object.fromEntries(Object.entries(env).filter(([, value]) => value)));
  for (const issue of parsed.error?.issues ?? []) invalid.add(String(issue.path[0]));

  if (env.PUBSUB_TOPIC && !env.PUBSUB_SUBSCRIPTION) invalid.add("PUBSUB_SUBSCRIPTION");
  if (env.PUBSUB_SUBSCRIPTION && !env.PUBSUB_TOPIC) invalid.add("PUBSUB_TOPIC");

  if (!app || !parsed.success || invalid.size > 0) throw new ConfigError([...invalid]);
  const e = parsed.data;
  return {
    ...app,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    google: { clientId: e.GOOGLE_CLIENT_ID, clientSecret: e.GOOGLE_CLIENT_SECRET },
    backfillDays: e.BACKFILL_DAYS,
    syncIntervalMs: e.SYNC_INTERVAL_MS,
    ingestConcurrency: e.INGEST_CONCURRENCY,
    gmailActions: e.GMAIL_ACTIONS === "on",
    ...(e.OTEL_EXPORTER_OTLP_ENDPOINT && { tracing: true as const }),
    ...(e.PUBSUB_TOPIC &&
      e.PUBSUB_SUBSCRIPTION && { pubsub: { topic: e.PUBSUB_TOPIC, subscription: e.PUBSUB_SUBSCRIPTION } }),
  };
}
