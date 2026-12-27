import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { ConnectorError } from "@eei/connectors";
import { type MailboxRef, retryReviewed, withOrg } from "@eei/db";
import { skipDbTests } from "@eei/db/testing";
import { fakeModel } from "@eei/llm/testing";
import type { Detector } from "@eei/pii";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connectMailbox } from "./cli.js";
import type { WorkerConfig } from "./config.js";
import { gmailMessage, MARCO, newPrefix, patterns, PHONE } from "./ingest.test-util.js";
import { createLogger } from "./log.js";
import { createWorkerDb, FakeAccount, FakeSubscription, workerConfig, type WorkerDb } from "./main.test-util.js";
import { startWorker, type WorkerOverrides } from "./main.js";
import { createQueues, type Queues } from "./queues.js";

const silent = createLogger({ write: () => {} });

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
    connectMailbox({ db: database.db, masterKey, clientFor, canModify: true, authorize: async () => ({ refreshToken: a.token }) });
  const start = async (
    over: Partial<WorkerConfig> = {},
    detectors = [patterns],
    openSubscription?: WorkerOverrides["openSubscription"],
    models?: WorkerOverrides["models"],
  ) => {
    const worker = await startWorker(
      { ...workerConfig({ databaseUrl: database.url, redisUrl, masterKey }), ...over },
      {
        detectors,
        clientFor,
        prefix,
        logger: createLogger({ write: (line) => void logs.push(line) }),
        ...(openSubscription && { openSubscription }),
        ...(models && { models }),
      },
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

  it("analyzes stored mail, also mail from before the model was configured", async () => {
    const owner = account("owner@acme.example");
    const ref = await connect(owner);
    owner.receive(gmailMessage("a1"));
    const first = await start();
    await expectStored(ref, ["a1"]);
    await first.stop();

    const model = fakeModel(() => ({
      category: "billing", priority: 2, summary: "An invoice.", actionItems: [], deadlines: [], needsReply: true, confidence: 1,
    }));
    await start({}, [patterns], undefined, { analyze: model });
    owner.receive(gmailMessage("a2"));
    await eventually(async () => {
      const { rows } = await database.admin.query("select status from insights where mailbox_id = $1", [ref.mailboxId]);
      expect(rows).toEqual([{ status: "ok" }, { status: "ok" }]);
    });
    expect(model.prompts.join("")).not.toMatch(/Marco|1234 5678/);
    expect(logs.join("")).not.toMatch(/An invoice/);
  });

  it("labels new mail, drafts a reply and writes the digest", async () => {
    const owner = account("owner@acme.example");
    const ref = await connect(owner);
    await database.admin.query("update mailboxes set settings = $1", [{ digestTime: "00:00" }]);
    owner.receive(gmailMessage("a1", { at: new Date() }));
    const analyze = fakeModel(() => ({
      category: "billing", priority: 1, summary: "[PERSON_1] sent an invoice.", actionItems: [], deadlines: [], needsReply: true, confidence: 1,
    }));
    // Answers the reply and the digest alike.
    const draft = fakeModel(() => ({ body: "Hello [PERSON_1]", overview: "One invoice." }));
    await start({ gmailActions: true }, [patterns], undefined, { analyze, draft });
    await eventually(() => {
      expect(owner.labels.get("a1")).toEqual(["EEI/Billing", "EEI/Today", "EEI/Needs reply"]);
      expect(owner.drafts).toHaveLength(1);
    });
    const digests = await database.admin.query("select items from digests where mailbox_id = $1", [ref.mailboxId]);
    expect(digests.rows).toHaveLength(1);
    expect([...analyze.prompts, ...draft.prompts].join("")).not.toMatch(/Marco|1234 5678/);
    expect(logs.join("")).not.toMatch(/Marco|invoice/i);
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

  it("stores a message that went to review during an outage after a retry", async () => {
    const owner = account("owner@acme.example");
    const ref = await connect(owner);
    let down = false;
    const model: Detector = {
      name: "model",
      detect: async () => {
        if (down) throw new Error("the model is not running");
        return [];
      },
    };
    await start({}, [patterns, model]);
    down = true;
    owner.receive(gmailMessage("a1"));
    await eventually(async () => {
      // Skips the wait before the next attempt.
      for (const job of await queues.ingest.getDelayed()) await job.promote().catch(() => {});
      expect(await database.rows(ref)).toMatchObject([{ status: "needs_review", review_reason: "detector_failed" }]);
    }, 10_000);

    down = false;
    expect(await withOrg(database.db, ref.orgId, (tx) => retryReviewed(tx))).toBe(1);
    await expectStored(ref, ["a1"]);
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

  describe("with Pub/Sub", () => {
    const pubsub = { topic: "projects/invented/topics/gmail", subscription: "projects/invented/subscriptions/worker" };
    /** Long enough that only the first tick and notifications cause syncs. */
    const syncIntervalMs = 3_600_000;
    let subscription: FakeSubscription;
    const open = vi.fn<NonNullable<WorkerOverrides["openSubscription"]>>();

    /** Every key under the prefix with its content; the queues use no other types. */
    const dumpRedis = async () => {
      const dump: unknown[] = [];
      for (const key of await redis.keys(`${prefix}:*`)) {
        const type = await redis.type(key);
        if (type === "hash") dump.push(key, await redis.hgetall(key));
        else if (type === "stream") dump.push(key, await redis.xrange(key, "-", "+"));
        else if (type === "zset") dump.push(key, await redis.zrange(key, 0, -1));
        else if (type === "list") dump.push(key, await redis.lrange(key, 0, -1));
        else if (type === "string") dump.push(key, await redis.get(key));
        else if (type !== "none") throw new Error(`cannot dump a Redis ${type}`);
      }
      return JSON.stringify(dump);
    };
    const syncs = (ref: MailboxRef) =>
      entries().filter((e) => e.job === "sync" && e.mailboxId === ref.mailboxId && e.ms !== undefined);

    beforeEach(() => {
      subscription = new FakeSubscription();
      open.mockReset().mockResolvedValue(subscription);
    });

    it("never loads the Pub/Sub library when it is not configured", async () => {
      const owner = account("owner@acme.example");
      const ref = await connect(owner);
      owner.receive(gmailMessage("a1"));
      await start({}, [patterns], open);
      await expectStored(ref, ["a1"]);
      expect(open).not.toHaveBeenCalled();
      expect(owner.watched).toEqual([]);
      // CommonJS modules stay in this cache however they were loaded; @eei/connectors tests that it shows this one.
      const { cache } = createRequire(import.meta.url);
      expect(Object.keys(cache).length).toBeGreaterThan(0);
      expect(Object.keys(cache).filter((path) => path.includes("@google-cloud/pubsub"))).toEqual([]);
    });

    it("watches at start and syncs on a notification, keeping the address to itself", async () => {
      const owner = account("owner@acme.example");
      const ref = await connect(owner);
      await start({ pubsub, syncIntervalMs }, [patterns], open);
      expect(open).toHaveBeenCalledExactlyOnceWith(pubsub.subscription);
      await eventually(() => expect(owner.watched).toEqual([pubsub.topic]));

      owner.receive(gmailMessage("a1"));
      const message = subscription.notify("Owner@Acme.example");
      await expectStored(ref, ["a1"]);
      expect(message.ack).toHaveBeenCalledTimes(1);
      expect(owner.watched).toHaveLength(1);
      expect(logs.join("")).not.toMatch(/acme|@/i);
      expect(await dumpRedis()).not.toMatch(/acme|@/i);
    });

    it("watches a mailbox that is connected while the worker runs", async () => {
      await start({ pubsub }, [patterns], open);
      const owner = account("owner@acme.example");
      await connect(owner);
      await eventually(() => expect(owner.watched).toEqual([pubsub.topic]));
    });

    it("syncs once more after a notification that arrives during a sync", async () => {
      const owner = account("owner@acme.example");
      const ref = await connect(owner);
      await start({ pubsub, syncIntervalMs }, [patterns], open);
      await eventually(() => expect(syncs(ref)).toHaveLength(1));

      let release = () => {};
      let reads = 0;
      let overlapping = 0;
      let atOnce = 0;
      owner.afterHistory = async () => {
        atOnce = Math.max(atOnce, ++overlapping);
        if (++reads === 1) await new Promise<void>((resolve) => (release = resolve));
        overlapping--;
      };
      subscription.notify(owner.email);
      await eventually(() => expect(reads).toBe(1));
      // Too late for the running sync, which has read the history already.
      owner.receive(gmailMessage("a1"));
      const during = [subscription.notify(owner.email), subscription.notify(owner.email)];
      await eventually(() => during.forEach((message) => expect(message.ack).toHaveBeenCalledTimes(1)));
      expect(reads).toBe(1);
      release();
      await expectStored(ref, ["a1"]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(reads).toBe(2);
      expect(atOnce).toBe(1);
    });

    it("a failed watch does not stop polling", async () => {
      const owner = account("owner@acme.example");
      const ref = await connect(owner);
      owner.watchError = new Error("owner@acme.example");
      await start({ pubsub }, [patterns], open);
      await eventually(() =>
        expect(entries()).toContainEqual(
          expect.objectContaining({ job: "watch", mailboxId: ref.mailboxId, outcome: "failed", code: "internal" }),
        ),
      );
      owner.receive(gmailMessage("a1"));
      await expectStored(ref, ["a1"]);
      expect(logs.join("")).not.toMatch(/acme|@/i);
    });

    it("keeps polling when the subscription cannot be opened or fails later", async () => {
      const owner = account("owner@acme.example");
      const ref = await connect(owner);
      open.mockRejectedValueOnce(new Error("owner@acme.example"));
      const first = await start({ pubsub }, [patterns], open);
      owner.receive(gmailMessage("a1"));
      await expectStored(ref, ["a1"]);
      await first.stop();

      await start({ pubsub }, [patterns], open);
      subscription.emit("error", Object.assign(new Error("owner@acme.example"), { code: 5 }));
      owner.receive(gmailMessage("a2"));
      await expectStored(ref, ["a1", "a2"]);
      expect(entries().filter((e) => e.job === "push").map((e) => e.code)).toEqual(["pubsub_failed", "not_found"]);
      expect(logs.join("")).not.toMatch(/acme|@/i);
    });

    it("stop() closes the subscription before it waits for the running sync", async () => {
      const owner = account("owner@acme.example");
      const ref = await connect(owner);
      const worker = await start({ pubsub, syncIntervalMs }, [patterns], open);
      await eventually(() => expect(syncs(ref)).toHaveLength(1));
      let release = () => {};
      const reading = new Promise<void>((started) => {
        owner.afterHistory = () => {
          started();
          return new Promise<void>((resolve) => (release = resolve));
        };
      });
      subscription.notify(owner.email);
      await reading;
      // Asks for one more sync, which the shutdown must not start.
      const during = subscription.notify(owner.email);
      await eventually(() => expect(during.ack).toHaveBeenCalledTimes(1));

      let stopped = false;
      const stopping = worker.stop().then(() => (stopped = true));
      await eventually(() => expect(subscription.close).toHaveBeenCalledTimes(1));
      expect(subscription.notify(owner.email).nack).toHaveBeenCalledTimes(1);
      expect(stopped).toBe(false);
      release();
      await stopping;
      expect(await queues.sync.getJobCounts("wait", "active")).toEqual({ wait: 0, active: 0 });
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
