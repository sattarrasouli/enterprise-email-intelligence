import { ConnectorError } from "@eei/connectors";
import { insertNeedsReviewIfPending, withOrg } from "@eei/db";
import { skipDbTests } from "@eei/db/testing";
import type { Detector } from "@eei/pii";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ingestMessage } from "./ingest.js";
import { startIngestWorker } from "./ingest-worker.js";
import { createLogger } from "./log.js";
import { createQueues, type IngestJob, type Queues } from "./queues.js";
import {
  createIngestFixture,
  gmailMessage,
  type IngestFixture,
  MARCO,
  newPrefix,
  OWNER,
  patterns,
  PHONE,
  sanitizerWith,
} from "./ingest.test-util.js";

// Like skipDbTests: under CI a missing URL fails instead of skipping.
const skip = skipDbTests || (!process.env.EEI_TEST_REDIS_URL && !process.env.CI);
const SECRET = `${MARCO.name} ${PHONE}`;
// Not just "1234", which random IDs and timestamps can contain.
const LEAK = /Marco|Rossi|1234 5678|acme\.example/;

const broken: Detector = {
  name: "broken",
  detect: async () => {
    throw new Error(SECRET);
  },
};

describe.skipIf(skip)("ingest queue", () => {
  const redisUrl = process.env.EEI_TEST_REDIS_URL ?? "";
  let f: IngestFixture;
  let redis: Redis;
  let prefix: string;
  let queues: Queues;
  let workers: { close(force?: boolean): Promise<void> }[];
  let logs: string[];

  const start = () => {
    const logger = createLogger({ write: (line) => void logs.push(line) });
    const worker = startIngestWorker({ ...f.deps, logger, redisUrl, prefix, concurrency: 1 });
    workers.push(worker);
    return worker;
  };
  const ingestJob = (messageId: string): IngestJob => ({ ...f.ref, messageId });
  const jobId = (messageId: string) => `${f.ref.mailboxId}-${messageId}`;
  const entries = () => logs.map((line) => JSON.parse(line) as Record<string, unknown>);

  const waitForRetry = (messageId: string, attemptsMade: number) =>
    vi.waitFor(
      async () => {
        const job = await queues.ingest.getJob(jobId(messageId));
        expect(job?.attemptsMade).toBe(attemptsMade);
        expect(await job?.getState()).toBe("delayed");
        return job!;
      },
      { timeout: 5000, interval: 20 },
    );
  const waitUntilGone = (messageId: string) =>
    vi.waitFor(async () => expect(await queues.ingest.getJob(jobId(messageId))).toBeUndefined(), {
      timeout: 5000,
      interval: 20,
    });
  /** Skips the backoff of the first four attempts, so the fifth and last one runs. */
  const runAllAttempts = async (messageId: string) => {
    for (let attempt = 1; attempt < 5; attempt++) await (await waitForRetry(messageId, attempt)).promote();
    await waitUntilGone(messageId);
  };

  /** All keys under the prefix with their whole content, whatever their type. */
  const dumpRedis = async (): Promise<string> => {
    const dump: unknown[] = [];
    for await (const keys of redis.scanStream({ match: `${prefix}:*` }) as AsyncIterable<string[]>) {
      for (const key of keys) {
        const type = await redis.type(key);
        const read: Record<string, () => Promise<unknown>> = {
          none: async () => null, // gone since the scan
          string: () => redis.get(key),
          hash: () => redis.hgetall(key),
          list: () => redis.lrange(key, 0, -1),
          set: () => redis.smembers(key),
          zset: () => redis.zrange(key, 0, -1),
          stream: () => redis.xrange(key, "-", "+"),
        };
        if (!read[type]) throw new Error(`cannot dump a Redis ${type}`);
        dump.push([key, type, await read[type]()]);
      }
    }
    return JSON.stringify(dump);
  };

  beforeAll(async () => {
    f = await createIngestFixture();
    redis = new Redis(redisUrl);
  });
  afterAll(async () => {
    await redis?.quit();
    await f?.drop();
  });
  beforeEach(async () => {
    await f.reset();
    prefix = newPrefix();
    queues = createQueues(redisUrl, createLogger({ write: () => {} }), prefix);
    workers = [];
    logs = [];
  });
  afterEach(async () => {
    await Promise.all(workers.map((worker) => worker.close(true)));
    await queues.close();
    for await (const keys of redis.scanStream({ match: `${prefix}:*` }) as AsyncIterable<string[]>) {
      if (keys.length > 0) await redis.del(keys);
    }
  });

  it("queues ids only, once per message", async () => {
    const extra = { ...ingestJob("a1"), subject: SECRET };
    await queues.enqueueIngest([extra, ingestJob("a2")]);
    await queues.enqueueIngest([ingestJob("a1")]);
    expect(await queues.ingest.count()).toBe(2);
    const job = await queues.ingest.getJob(jobId("a1"));
    expect(job?.data).toEqual(ingestJob("a1"));
    expect(job?.opts).toMatchObject({
      attempts: 5,
      backoff: { type: "exponential", delay: 5000 },
      removeOnComplete: true,
      removeOnFail: true,
    });
  });

  it("ingests a queued message and logs only its outcome", async () => {
    await f.receive(gmailMessage("a1"));
    const worker = start();
    expect(worker.bull.opts.lockDuration).toBe(120_000);
    await queues.enqueueIngest([ingestJob("a1")]);
    await waitUntilGone("a1");
    expect(await f.rows()).toMatchObject([{ status: "sanitized" }]);
    await vi.waitFor(() =>
      expect(entries()).toEqual([
        {
          level: 30,
          time: expect.any(Number),
          ...ingestJob("a1"),
          job: "ingest",
          outcome: "stored",
          ms: expect.any(Number),
        },
      ]),
    );
    const dump = await dumpRedis();
    expect(dump).toContain("returnvalue");
    expect(dump).not.toMatch(LEAK);
  });

  it.each([
    [
      "detector_failed",
      () => {
        f.deps.sanitizer = sanitizerWith(patterns, broken);
      },
    ],
    [
      "internal",
      () => {
        f.deps.sanitizer = {
          sanitize: async () => {
            throw new Error(SECRET, { cause: new Error(SECRET) });
          },
        };
      },
    ],
  ])("puts only codes in Redis and logs when a job fails with %s", async (code, arrange) => {
    arrange();
    await f.receive(gmailMessage("a1"));
    start();
    await queues.enqueueIngest([ingestJob("a1")]);

    const delayed = await waitForRetry("a1", 1);
    expect(delayed).toMatchObject({ failedReason: code, stacktrace: [`SafeError: ${code}`] });
    const whileDelayed = await dumpRedis();
    expect(whileDelayed).toContain(code);
    expect(whileDelayed).toContain('"stream"');
    expect(whileDelayed).not.toMatch(LEAK);

    await runAllAttempts("a1");
    expect(await f.rows()).toMatchObject([{ status: "needs_review", review_reason: code, text: null }]);
    expect(await f.pending()).toEqual([]);
    const afterwards = await dumpRedis();
    expect(afterwards).toContain("needs_review");
    expect(afterwards).not.toMatch(LEAK);

    await vi.waitFor(() =>
      expect(entries().map((e) => [e.outcome, e.code])).toEqual([
        ...Array.from({ length: 4 }, () => ["retry", code]),
        ["needs_review", undefined],
      ]),
    );
    expect(logs.join("")).not.toMatch(LEAK);
    expect(logs.join("")).not.toContain(OWNER);
  });

  it("puts only codes in Redis when a job has failed for good", async () => {
    await f.receive(gmailMessage("a1"));
    f.getMessage.mockRejectedValue(
      Object.assign(new ConnectorError("fetch_failed"), { message: SECRET, cause: new Error(SECRET) }),
    );
    start();
    // Kept after failing, unlike in production, so the failed state can be read.
    await queues.ingest.add("ingest", ingestJob("a1"), { jobId: jobId("a1"), attempts: 1, removeOnFail: false });
    await vi.waitFor(async () => expect(await queues.ingest.getFailedCount()).toBe(1), { timeout: 5000 });
    const dump = await dumpRedis();
    expect(dump).toContain("SafeError: fetch_failed");
    expect(dump).not.toMatch(LEAK);
    await vi.waitFor(() => expect(entries()).toMatchObject([{ outcome: "failed", code: "fetch_failed" }]));
    expect(logs.join("")).not.toMatch(LEAK);
  });

  it("processes a message again after its job failed for good", async () => {
    await f.receive(gmailMessage("a1"));
    f.getMessage.mockRejectedValue(new ConnectorError("fetch_failed"));
    start();
    await queues.enqueueIngest([ingestJob("a1")]);
    await runAllAttempts("a1");
    expect(f.getMessage).toHaveBeenCalledTimes(5);
    await vi.waitFor(() => expect(entries().at(-1)).toMatchObject({ outcome: "failed", code: "fetch_failed" }));
    expect(await f.rows()).toEqual([]);
    expect(await f.pending()).toEqual(["a1"]);

    f.getMessage.mockResolvedValue(gmailMessage("a1"));
    await queues.enqueueIngest([ingestJob("a1")]);
    await vi.waitFor(async () => expect(await f.rows()).toMatchObject([{ status: "sanitized" }]), { timeout: 5000 });
    expect(await f.pending()).toEqual([]);
  });

  it("ends without a second Gmail call after auth_revoked", async () => {
    await f.receive(gmailMessage("a1"));
    f.getMessage.mockRejectedValue(new ConnectorError("auth_revoked"));
    start();
    await queues.enqueueIngest([ingestJob("a1")]);
    await (await waitForRetry("a1", 1)).promote();
    await waitUntilGone("a1");
    expect(f.getMessage).toHaveBeenCalledTimes(1);
    expect((await f.mailbox())?.status).toBe("needs_reauth");
    expect(await f.rows()).toEqual([]);
    expect(await f.pending()).toEqual(["a1"]);
  });

  /** Leaves a job behind that BullMQ will fail without running it, as after repeated crashes. */
  const stallTooOften = async (messageId: string) => {
    await queues.enqueueIngest([ingestJob(messageId)]);
    const crashing = new Worker("ingest", () => new Promise(() => {}), {
      connection: { url: redisUrl },
      prefix,
      lockDuration: 50,
      skipLockRenewal: true,
      stalledInterval: 60,
      maxStalledCount: 0,
    });
    crashing.on("error", () => {});
    workers.push(crashing);
    await new Promise((resolve) => crashing.once("stalled", resolve));
    await crashing.close(true);
  };

  it("stores needs_review when a job stalled too often", async () => {
    await f.receive(gmailMessage("a1"));
    await stallTooOften("a1");
    start();
    await vi.waitFor(
      async () => expect(await f.rows()).toMatchObject([{ status: "needs_review", review_reason: "internal" }]),
      { timeout: 5000 },
    );
    expect(f.getMessage).not.toHaveBeenCalled();
    expect(await f.pending()).toEqual([]);
    await waitUntilGone("a1");
    await vi.waitFor(() =>
      expect(entries().map((e) => [e.outcome, e.code])).toEqual([
        ["needs_review", undefined],
        ["failed", "internal"],
      ]),
    );
  });

  it("close() waits until a failed job has been recorded", async () => {
    await f.receive(gmailMessage("a1"));
    await stallTooOften("a1");
    let release = () => {};
    let locked = () => {};
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    // Holds the pending row, so the record of the failure has to wait.
    const holding = withOrg(f.db, f.ref.orgId, async (tx) => {
      await insertNeedsReviewIfPending(tx, { mailboxId: f.ref.mailboxId, messageId: "a1", reason: "internal" });
      locked();
      await new Promise<void>((resolve) => (release = resolve));
      throw new Error("roll back");
    }).catch(() => {});
    await isLocked;

    const worker = start();
    await waitUntilGone("a1");
    let closed = false;
    const closing = worker.close().then(() => (closed = true));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(closed).toBe(false);
    release();
    await Promise.all([holding, closing]);
    expect(await f.rows()).toMatchObject([{ status: "needs_review", review_reason: "internal" }]);
  });

  it.each([
    ["was skipped as spam", "skipped", () => f.receive(gmailMessage("a1", { labels: ["SPAM"] }))],
    [
      "was not found",
      "skipped",
      async () => {
        await f.receive(gmailMessage("a1"));
        f.inbox.clear();
      },
    ],
    ["was stored", "stored", () => f.receive(gmailMessage("a1"))],
  ])("changes nothing when a job dies after its message %s", async (_case, outcome, arrange) => {
    await arrange();
    await stallTooOften("a1");
    // What the job had finished before its process died.
    expect(await ingestMessage(f.deps, ingestJob("a1"), { isLast: false })).toBe(outcome);
    const before = await f.dumpAllTables();
    start();
    // Logged once the failure is dealt with.
    await vi.waitFor(() => expect(entries()).toMatchObject([{ outcome: "failed", code: "internal" }]), {
      timeout: 5000,
    });
    expect(await f.dumpAllTables()).toEqual(before);
    expect(await f.rows()).toHaveLength(outcome === "stored" ? 1 : 0);
    expect(await f.pending()).toEqual([]);
  });

  it("fails a malformed job without repeating its data", async () => {
    start();
    await queues.ingest.add("ingest", { note: SECRET } as unknown as IngestJob, { attempts: 1 });
    await vi.waitFor(() => expect(entries()).toMatchObject([{ outcome: "failed", code: "internal" }]), {
      timeout: 5000,
    });
    expect(logs.join("")).not.toMatch(LEAK);
  });
});
