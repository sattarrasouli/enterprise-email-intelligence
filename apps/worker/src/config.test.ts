import { ConfigError, loadConfig } from "@eei/core";
import { describe, expect, it } from "vitest";
import { loadWorkerConfig } from "./config.js";

const base = {
  LLM_SANITIZE: "ollama:llama3.2:3b",
  VAULT_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
  DATABASE_URL: "postgres://eei:db-secret@db.example/eei",
  REDIS_URL: "redis://redis.example:6379",
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
};

function configError(env: Record<string, string | undefined>): ConfigError {
  try {
    loadWorkerConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error("expected a ConfigError");
}

describe("loadWorkerConfig", () => {
  it("extends the app config and applies defaults", () => {
    expect(loadWorkerConfig(base)).toEqual({
      ...loadConfig(base),
      databaseUrl: base.DATABASE_URL,
      redisUrl: base.REDIS_URL,
      google: { clientId: "client-id", clientSecret: "client-secret" },
      backfillDays: 7,
      syncIntervalMs: 120_000,
      ingestConcurrency: 2,
      gmailActions: false,
    });
  });

  it("reads the optional settings", () => {
    const config = loadWorkerConfig({
      ...base,
      BACKFILL_DAYS: "0",
      SYNC_INTERVAL_MS: "5000",
      INGEST_CONCURRENCY: "4",
      PUBSUB_TOPIC: "projects/p/topics/t",
      PUBSUB_SUBSCRIPTION: "projects/p/subscriptions/s",
    });
    expect(config).toMatchObject({
      backfillDays: 0,
      syncIntervalMs: 5000,
      ingestConcurrency: 4,
      pubsub: { topic: "projects/p/topics/t", subscription: "projects/p/subscriptions/s" },
    });
  });

  it("rejects config with only one Pub/Sub variable", () => {
    expect(configError({ ...base, PUBSUB_TOPIC: "t" }).keys).toEqual(["PUBSUB_SUBSCRIPTION"]);
    expect(configError({ ...base, PUBSUB_SUBSCRIPTION: "s", PUBSUB_TOPIC: "" }).keys).toEqual(["PUBSUB_TOPIC"]);
  });

  it("treats empty Pub/Sub variables as not configured", () => {
    expect(loadWorkerConfig({ ...base, PUBSUB_TOPIC: "", PUBSUB_SUBSCRIPTION: "" })).not.toHaveProperty("pubsub");
  });

  it("names every missing key, from the app config too", () => {
    expect(configError({}).keys.toSorted()).toEqual(Object.keys(base).toSorted());
  });

  it.each([
    ["DATABASE_URL", "mysql://db.example/bad-value"],
    ["REDIS_URL", "bad-value"],
    ["BACKFILL_DAYS", "-1"],
    ["BACKFILL_DAYS", "1.5"],
    ["SYNC_INTERVAL_MS", "0"],
    ["INGEST_CONCURRENCY", "bad-value"],
  ])("rejects an invalid %s (%s) without quoting it", (key, value) => {
    const error = configError({ ...base, [key]: value });
    expect(error.message).toBe(`Invalid configuration: ${key}`);
    expect(error.cause).toBeUndefined();
  });
});
