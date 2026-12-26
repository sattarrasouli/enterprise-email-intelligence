import { skipDbTests } from "@eei/db/testing";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { newPrefix } from "./ingest.test-util.js";
import { createLogger } from "./log.js";
import { createQueues, type Queues, type SyncJob } from "./queues.js";
import { ensureSchedule, scheduleSyncs, watchSchedule } from "./sync-worker.js";

const HOUR = 3_600_000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function captureLogs() {
  const logs: string[] = [];
  return { logs, logger: createLogger({ write: (line) => void logs.push(line) }) };
}

describe("watchSchedule", () => {
  const upsert = vi.fn(async () => {});
  const remove = vi.fn(async () => true);
  const read = vi.fn<() => Promise<undefined>>();
  const queue = { getJobScheduler: read, upsertJobScheduler: upsert, removeJobScheduler: remove };
  const watch = (logger = captureLogs().logger) => watchSchedule(queue as unknown as Queue<SyncJob>, 20, logger);

  beforeEach(() => {
    vi.resetAllMocks();
    read.mockResolvedValue(undefined);
  });

  it("logs only a code when Redis fails, and tries again", async () => {
    const { logs, logger } = captureLogs();
    read.mockRejectedValueOnce(new Error("redis://:invented-password@host"));
    const watcher = watch(logger);
    await vi.waitFor(() => expect(upsert).toHaveBeenCalled());
    await watcher.stop();
    expect(JSON.parse(logs[0]!)).toEqual({
      level: 50,
      time: expect.any(Number),
      job: "sync",
      outcome: "schedule_check_failed",
      code: "internal",
    });
    expect(logs.join("")).not.toContain("invented");
  });

  it("stop() waits for the check in progress, which then changes nothing", async () => {
    let answer = () => {};
    read.mockImplementation(() => new Promise((resolve) => (answer = () => resolve(undefined))));
    const watcher = watch();
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    // Checks never overlap.
    await pause(80);
    expect(read).toHaveBeenCalledTimes(1);

    let stopped = false;
    const stopping = watcher.stop().then(() => (stopped = true));
    await pause(50);
    expect(stopped).toBe(false);
    answer();
    await stopping;
    await pause(80);
    expect(read).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });
});

// Like skipDbTests: under CI a missing URL fails instead of skipping.
describe.skipIf(skipDbTests || (!process.env.EEI_TEST_REDIS_URL && !process.env.CI))("ensureSchedule", () => {
  const redisUrl = process.env.EEI_TEST_REDIS_URL ?? "";
  let redis: Redis;
  let prefix: string;
  let queues: Queues;

  beforeAll(() => {
    redis = new Redis(redisUrl);
  });
  afterAll(() => redis?.quit());
  beforeEach(() => {
    prefix = newPrefix();
    queues = createQueues(redisUrl, captureLogs().logger, prefix);
  });
  afterEach(async () => {
    await queues.close();
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length > 0) await redis.del(keys);
  });

  /** The next tick is an hour away; the first one is put away as if it had run. */
  const scheduleNextInAnHour = async () => {
    await scheduleSyncs(queues.sync, HOUR);
    const worker = new Worker("sync", async () => {}, { connection: { url: redisUrl }, prefix });
    worker.on("error", () => {});
    await vi.waitFor(async () => {
      expect(await queues.sync.getJobCounts("wait", "active", "delayed")).toEqual({ wait: 0, active: 0, delayed: 1 });
    });
    await worker.close();
  };

  it("leaves a healthy schedule exactly as it is", async () => {
    await scheduleNextInAnHour();
    const key = (name: string) => `${prefix}:sync:${name}`;
    const [next, nextAt] = await redis.zrange(key("delayed"), 0, -1, "WITHSCORES");
    const state = async () => ({
      schedules: await redis.zrange(key("repeat"), 0, -1, "WITHSCORES"),
      settings: await redis.hgetall(key("repeat:tick")),
      delayed: await redis.zrange(key("delayed"), 0, -1, "WITHSCORES"),
      nextTick: await redis.hgetall(key(next!)),
    });
    const before = await state();
    expect(before).toMatchObject({ settings: { every: String(HOUR) }, delayed: [next, nextAt], nextTick: { name: "tick" } });
    for (let i = 0; i < 5; i++) expect(await ensureSchedule(queues.sync, HOUR)).toBe(false);
    expect(await state()).toEqual(before);
  });

  it("does not mistake a schedule in motion for a broken one", async () => {
    let ticks = 0;
    await scheduleSyncs(queues.sync, 20);
    const worker = new Worker("sync", async () => void ticks++, { connection: { url: redisUrl }, prefix });
    worker.on("error", () => {});
    const until = Date.now() + 1500;
    let checks = 0;
    let restored = 0;
    while (Date.now() < until) {
      checks++;
      if (await ensureSchedule(queues.sync, 20)) restored++;
    }
    await worker.close();
    expect(ticks).toBeGreaterThan(20);
    expect(checks).toBeGreaterThan(100);
    expect(restored).toBe(0);
  });

  it.each([
    ["the schedule and its jobs", async () => redis.del(await redis.keys(`${prefix}:*`))],
    ["the schedule's settings", () => redis.del(`${prefix}:sync:repeat:tick`)],
    ["the schedule's next time", () => redis.del(`${prefix}:sync:repeat`)],
    ["the list with the next tick", () => redis.del(`${prefix}:sync:delayed`)],
    [
      "the next tick itself",
      async () => redis.del(`${prefix}:sync:repeat:tick:${(await queues.sync.getJobScheduler("tick"))!.next}`),
    ],
    ["the current interval", () => scheduleSyncs(queues.sync, 2 * HOUR)],
  ])("restores one schedule, due at once, after losing %s", async (_case, lose) => {
    await scheduleNextInAnHour();
    await lose();
    expect(await ensureSchedule(queues.sync, HOUR)).toBe(true);
    expect(await queues.sync.getJobSchedulers()).toMatchObject([{ key: "tick", every: HOUR }]);
    expect(await queues.sync.getWaitingCount()).toBeGreaterThan(0);
    expect(await ensureSchedule(queues.sync, HOUR)).toBe(false);
  });

  it("ends with one schedule when several workers restore it at once", async () => {
    const others = Array.from({ length: 4 }, () => createQueues(redisUrl, captureLogs().logger, prefix));
    const all = [queues, ...others];
    await Promise.all(all.map((q) => q.sync.waitUntilReady()));
    await Promise.all(all.map((q) => ensureSchedule(q.sync, HOUR)));
    const worker = new Worker("sync", async () => {}, { connection: { url: redisUrl }, prefix });
    worker.on("error", () => {});
    await vi.waitFor(async () =>
      expect(await queues.sync.getJobCounts("wait", "active", "delayed")).toEqual({ wait: 0, active: 0, delayed: 1 }),
    );
    expect(await queues.sync.getJobSchedulers()).toHaveLength(1);
    await worker.close();
    await Promise.all(others.map((q) => q.close()));
  });
});
