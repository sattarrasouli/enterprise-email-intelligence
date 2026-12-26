import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { type AddressInfo, createServer, type Server } from "node:net";
import { ConnectorError } from "@eei/connectors";
import type { MailboxRef } from "@eei/db";
import { skipDbTests } from "@eei/db/testing";
import { LocalityError } from "@eei/llm";
import type { Detector } from "@eei/pii";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connectMailbox } from "./cli.js";
import type { WorkerConfig } from "./config.js";
import { gmailMessage, MARCO, newPrefix, patterns, PHONE } from "./ingest.test-util.js";
import { createLogger } from "./log.js";
import { createWorkerDb, FakeAccount, workerConfig, type WorkerDb } from "./main.test-util.js";
import { startWorker } from "./main.js";
import { createQueues, type Queues } from "./queues.js";

const silent = createLogger({ write: () => {} });

describe("startWorker, before it connects", () => {
  let server: Server;
  let connections: number;
  let config: WorkerConfig;

  beforeEach(async () => {
    connections = 0;
    server = createServer((socket) => {
      connections++;
      socket.destroy();
    });
    await once(server.listen(0, "127.0.0.1"), "listening");
    const { port } = server.address() as AddressInfo;
    config = workerConfig({ databaseUrl: `postgres://u@127.0.0.1:${port}/x`, redisUrl: `redis://127.0.0.1:${port}` });
    return () => void server.close();
  });

  it("refuses to start with a cloud sanitize model", async () => {
    config.llm.sanitize = "deepseek:deepseek-chat";
    config.deepseek = { apiKey: "invented" };
    const detect = vi.fn<Detector["detect"]>(async () => []);
    await expect(startWorker(config, { detectors: [{ name: "d", detect }], logger: silent })).rejects.toThrow(
      LocalityError,
    );
    expect(detect).not.toHaveBeenCalled();
    expect(connections).toBe(0);
  });

  it("refuses to start when a detector fails its probe", async () => {
    let probe = "";
    const broken: Detector = {
      name: "broken",
      detect: async (text) => {
        probe = text;
        throw new Error(`cannot read ${text}`);
      },
    };
    const error = await startWorker(config, { detectors: [patterns, broken], logger: silent }).catch((e: unknown) => e);
    expect(probe).not.toBe("");
    expect(error).toMatchObject({ message: 'Detector "broken" failed its startup check.' });
    expect((error as Error).cause).toBeUndefined();
    expect(connections).toBe(0);
  });

  it("refuses to start when a detector is too slow for real mail", async () => {
    config.pii.detectorTimeoutMs = 100;
    // Stops on abort with an error of its own, as the local model's client does.
    const slow: Detector = {
      name: "slow",
      detect: (text, signal) =>
        new Promise((resolve, reject) => {
          if (text.length < 1000) return resolve([]);
          signal.addEventListener("abort", () => reject(new Error(`aborted: ${text}`)));
        }),
    };
    const error = await startWorker(config, { detectors: [patterns, slow], logger: silent }).catch((e: unknown) => e);
    // The whole message, so it cannot hold any of the text.
    expect(error).toMatchObject({
      message:
        'Detector "slow" is too slow for mail of normal length. ' +
        "Raise PII_DETECTOR_TIMEOUT_MS, or use a smaller or faster model.",
    });
    expect((error as Error).cause).toBeUndefined();
    expect(connections).toBe(0);
  });
});

// Like skipDbTests: under CI a missing URL fails instead of skipping.
const skip = skipDbTests || (!process.env.EEI_TEST_REDIS_URL && !process.env.CI);

describe.skipIf(skip)("startWorker", () => {
  // A Redis database of its own, so that its connections can be counted.
  const redisUrl = `${process.env.EEI_TEST_REDIS_URL}/1`;
  const masterKey = randomBytes(32);
  let database: WorkerDb;
  let redis: Redis;
  let prefix: string;
  let queues: Queues;
  let accounts: FakeAccount[];
  let logs: string[];
  let running: { stop(): Promise<void> }[];

  const clientFor = (token: string) => {
    const account = accounts.find((a) => a.token === token || token.startsWith(`${a.email}/`));
    if (!account) throw new Error("no such account");
    return account.client(token);
  };
  const account = (email: string) => {
    const created = new FakeAccount(email, `${email}/1`);
    accounts.push(created);
    return created;
  };
  const connect = (a: FakeAccount): Promise<MailboxRef> =>
    connectMailbox({ db: database.db, masterKey, clientFor, authorize: async () => ({ refreshToken: a.token }) });
  const start = async (over: Partial<WorkerConfig> = {}, detectors = [patterns]) => {
    const worker = await startWorker(
      { ...workerConfig({ databaseUrl: database.url, redisUrl, masterKey }), ...over },
      { detectors, clientFor, prefix, logger: createLogger({ write: (line) => void logs.push(line) }) },
    );
    running.push(worker);
    return worker;
  };
  const entries = () => logs.map((line) => JSON.parse(line) as Record<string, unknown>);
  const eventually = (check: () => unknown, timeout = 5000) => vi.waitFor(check, { timeout, interval: 20 });
  const expectStored = (ref: MailboxRef, ids: string[], timeout?: number) =>
    eventually(async () => {
      const rows = await database.rows(ref);
      expect(rows.map((r) => [r.provider_message_id, r.status])).toEqual(ids.map((id) => [id, "sanitized"]));
      expect(await database.pending(ref)).toEqual([]);
    }, timeout);
  const redisClients = async () => ((await redis.client("LIST")) as string).split("\n").filter((l) => / db=1 /.test(l));

  beforeAll(async () => {
    database = await createWorkerDb();
    redis = new Redis(redisUrl);
  });
  afterAll(async () => {
    await redis?.quit();
    await database?.drop();
  });
  beforeEach(async () => {
    await database.clear();
    prefix = newPrefix();
    queues = createQueues(redisUrl, silent, prefix);
    accounts = [];
    logs = [];
    running = [];
  });
  afterEach(async () => {
    await Promise.all(running.map((worker) => worker.stop()));
    await queues.close();
    for await (const keys of redis.scanStream({ match: `${prefix}:*` }) as AsyncIterable<string[]>) {
      if (keys.length > 0) await redis.del(keys);
    }
  });

  it("end to end: a new message becomes a sanitized row", async () => {
    const owner = account("owner@acme.example");
    const ref = await connect(owner);
    await start();
    await eventually(() => expect(entries()).toContainEqual(expect.objectContaining({ outcome: "backfill" })));

    owner.receive(gmailMessage("a1"));
    await expectStored(ref, ["a1"]);
    const [row] = await database.rows(ref);
    expect(row?.text).toContain("[PHONE_1]");
    expect(JSON.stringify(row)).not.toMatch(/Marco|1234 5678/);
    // Stored through a job queued by a sync, and each tick leaves nothing behind.
    expect(await queues.sync.getCompletedCount()).toBe(0);
    expect(logs.join("")).not.toMatch(/Marco|1234 5678|acme\.example|@/);
  });

  it("starts with a detector that is slow but within its limit", async () => {
    const steady: Detector = {
      name: "steady",
      detect: async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return [];
      },
    };
    const owner = account("owner@acme.example");
    const ref = await connect(owner);
    owner.receive(gmailMessage("a1"));
    await start({}, [patterns, steady]);
    await expectStored(ref, ["a1"]);
  });

  it("syncs right after starting, not one interval later", async () => {
    const owner = account("owner@acme.example");
    const ref = await connect(owner);
    owner.receive(gmailMessage("a1"));
    await (await start({ syncIntervalMs: 3_600_000 })).stop();
    await start({ syncIntervalMs: 3_600_000 });
    await expectStored(ref, ["a1"]);
    owner.receive(gmailMessage("a2"));
    await running[1]!.stop();
    await start({ syncIntervalMs: 3_600_000 });
    await expectStored(ref, ["a1", "a2"]);
  });

  it("restarting with a different interval leaves one schedule", async () => {
    await (await start({ syncIntervalMs: 3_600_000 })).stop();
    await start({ syncIntervalMs: 1_800_000 });
    // The first tick has run, so only the next one is waiting.
    await eventually(async () =>
      expect(await queues.sync.getJobCounts("wait", "active", "delayed")).toEqual({ wait: 0, active: 0, delayed: 1 }),
    );
    expect(await queues.sync.getJobSchedulers()).toMatchObject([{ every: 1_800_000 }]);
    const [next] = await queues.sync.getDelayed();
    expect(next!.delay).toBeLessThanOrEqual(1_800_000);
  });

  it("resumes syncing by itself after Redis loses its data", async () => {
    const owner = account("owner@acme.example");
    const ref = await connect(owner);
    owner.receive(gmailMessage("a1"));
    const worker = await start({ syncIntervalMs: 500 });
    await expectStored(ref, ["a1"]);

    // In one step, so that a running tick cannot put anything back in between.
    const deleted = await redis.eval(
      "local keys = redis.call('KEYS', ARGV[1]) for _, key in ipairs(keys) do redis.call('DEL', key) end return #keys",
      0,
      `${prefix}:*`,
    );
    expect(deleted).toBeGreaterThan(0);
    owner.receive(gmailMessage("a2"));
    await expectStored(ref, ["a1", "a2"]);
    expect(await queues.sync.getJobSchedulers()).toHaveLength(1);

    await worker.stop();
    const left = await queues.sync.getJobSchedulers();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(await queues.sync.getJobSchedulers()).toEqual(left);
  });

  it("one mailbox failing to sync does not stop another", async () => {
    const bad = account("bad@acme.example");
    const good = account("good@acme.example");
    const badRef = await connect(bad);
    const goodRef = await connect(good);
    bad.syncError = new Error(`${MARCO.name} ${PHONE}`);
    good.receive(gmailMessage("a1"));
    await start();
    await expectStored(goodRef, ["a1"]);
    const failures = () => entries().filter((e) => e.outcome === "failed");
    // The next tick tries again.
    await eventually(() => expect(failures().length).toBeGreaterThan(1));
    expect(failures()[0]).toEqual({
      level: 40,
      time: expect.any(Number),
      job: "sync",
      mailboxId: badRef.mailboxId,
      outcome: "failed",
      code: "internal",
    });
    expect(logs.join("")).not.toMatch(/Marco|1234 5678/);

    bad.syncError = undefined;
    bad.receive(gmailMessage("b1"));
    await expectStored(badRef, ["b1"]);
  });

  it("stores every message once when access is revoked half-way and the mailbox reconnected", async () => {
    const owner = account("owner@acme.example");
    const ref = await connect(owner);
    const ids = ["a1", "a2", "a3", "a4", "a5"];
    owner.receive(...ids.map((id) => gmailMessage(id)));
    // Google withdraws the grant while the third message is being fetched.
    owner.beforeFetch = () => {
      if (owner.fetched.length === 3) owner.token = "owner@acme.example/2";
    };
    await start();
    await eventually(async () => {
      const { rows } = await database.admin.query("select status from mailboxes");
      expect(rows).toEqual([{ status: "needs_reauth" }]);
    });
    expect(await database.rows(ref)).toHaveLength(2);
    expect(await database.pending(ref)).toHaveLength(3);
    owner.receive(gmailMessage("a6"));

    expect(await connect(owner)).toEqual(ref);
    // The interrupted job waits 5 s before its next attempt.
    await expectStored(ref, [...ids, "a6"], 15_000);
    expect(entries().filter((e) => e.outcome === "stored").map((e) => e.messageId).sort()).toEqual([...ids, "a6"]);
  });

  it("stores a message that failed all attempts once Gmail recovers", async () => {
    const owner = account("owner@acme.example");
    const ref = await connect(owner);
    owner.receive(gmailMessage("a1"));
    let down = true;
    owner.beforeFetch = () => {
      if (down) throw new ConnectorError("fetch_failed");
    };
    /** Skips the wait before the next attempt. */
    const retryNow = async () => {
      for (const job of await queues.ingest.getDelayed()) await job.promote().catch(() => {});
    };
    await start();
    await eventually(async () => {
      await retryNow();
      expect(entries()).toContainEqual(
        expect.objectContaining({ messageId: "a1", outcome: "failed", code: "fetch_failed" }),
      );
    }, 10_000);
    expect(owner.fetched.length).toBeGreaterThanOrEqual(5);
    expect(await database.rows(ref)).toEqual([]);
    expect(await database.pending(ref)).toEqual(["a1"]);

    down = false;
    await eventually(async () => {
      await retryNow();
      expect(await database.rows(ref)).toMatchObject([{ status: "sanitized" }]);
    }, 10_000);
    expect(await database.pending(ref)).toEqual([]);
  });

  it("stop() finishes the running job and closes connections", async () => {
    const owner = account("owner@acme.example");
    const ref = await connect(owner);
    owner.receive(gmailMessage("a1"), gmailMessage("a2"));
    let release = () => {};
    owner.beforeFetch = () => new Promise<void>((resolve) => (release = resolve));
    const named = new URL(database.url);
    named.searchParams.set("application_name", "worker-under-test");
    const dbClients = async () =>
      (await database.admin.query("select 1 from pg_stat_activity where application_name = 'worker-under-test'")).rowCount;
    const redisBefore = (await redisClients()).length;

    const worker = await start({ databaseUrl: named.href });
    await eventually(() => expect(owner.fetched).toHaveLength(1));
    expect(await dbClients()).toBeGreaterThan(0);
    expect((await redisClients()).length).toBeGreaterThan(redisBefore);

    let stopped = false;
    const stopping = worker.stop().then(() => (stopped = true));
    // A second call joins the first shutdown.
    const again = worker.stop();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(stopped).toBe(false);
    release();
    await Promise.all([stopping, again]);

    // The running message is stored; the queued one is left for the next start.
    expect(await database.rows(ref)).toMatchObject([{ provider_message_id: "a1", status: "sanitized" }]);
    expect(await database.pending(ref)).toEqual(["a2"]);
    expect(owner.fetched).toHaveLength(1);
    await eventually(async () => {
      expect(await dbClients()).toBe(0);
      expect((await redisClients()).length).toBe(redisBefore);
    });
  });

  it("refuses to start without Redis, and logs only codes meanwhile", async () => {
    const unreachable = "redis://:invented-password@127.0.0.1:1";
    await expect(start({ redisUrl: unreachable })).rejects.toThrow("Redis cannot be used.");
    expect(entries()).toContainEqual({
      level: 50,
      time: expect.any(Number),
      job: "sync",
      outcome: "queue_error",
      code: "internal",
    });
    expect(logs.join("")).not.toContain("invented-password");
  });

  it("refuses to start with a database that is not migrated", async () => {
    const other = await createWorkerDb();
    try {
      await other.admin.query("delete from drizzle.__drizzle_migrations");
      await expect(start({ databaseUrl: other.url })).rejects.toThrow("pnpm db:migrate");
    } finally {
      await other.drop();
    }
  });
});
