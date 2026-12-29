import { randomBytes, randomUUID } from "node:crypto";
import { ConnectorError, type GmailClient } from "@eei/connectors";
import {
  createOrg,
  type Db,
  getDataKey,
  getMailbox,
  insertNeedsReview,
  listPending,
  type MailboxRef,
  markNeedsReauth,
  upsertMailbox,
  withOrg,
} from "@eei/db";
import { createTestDb, skipDbTests } from "@eei/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { IngestJob } from "./queues.js";
import { syncMailbox } from "./sync.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const masterKey = randomBytes(32);

describe.skipIf(skipDbTests)("syncMailbox", () => {
  let test: Awaited<ReturnType<typeof createTestDb>>;
  let db: Db;
  let ref: MailboxRef;
  /** When the mailbox was connected; test times are offsets from it. */
  let connectedAt: number;
  let clock: number;
  let listed: string[];

  const gmail = {
    getProfile: vi.fn<GmailClient["getProfile"]>(),
    listMessageIds: vi.fn<GmailClient["listMessageIds"]>(),
    listHistory: vi.fn<GmailClient["listHistory"]>(),
    getMessage: vi.fn<GmailClient["getMessage"]>(),
    watch: vi.fn<GmailClient["watch"]>(),
  };
  const clientFor = vi.fn<(refreshToken: string) => GmailClient>();
  const enqueue = vi.fn<(jobs: IngestJob[]) => Promise<void>>();

  const sync = (backfillDays = 7, target = ref) =>
    syncMailbox({ db, masterKey, clientFor, enqueue, backfillDays, now: () => new Date(clock) }, target);
  const syncAt = (offset: number, backfillDays = 7) => {
    clock = connectedAt + offset;
    return sync(backfillDays);
  };
  const connect = (refreshToken: string) =>
    withOrg(db, ref.orgId, async (tx) =>
      upsertMailbox(
        tx,
        { email: "owner@acme.example", refreshToken, historyId: "100" },
        await getDataKey(tx, masterKey),
      ),
    );
  const read = async () => {
    const mailbox = await withOrg(db, ref.orgId, async (tx) =>
      getMailbox(tx, ref.mailboxId, await getDataKey(tx, masterKey)),
    );
    if (!mailbox) throw new Error("mailbox missing");
    return mailbox;
  };
  const pending = () => withOrg(db, ref.orgId, (tx) => listPending(tx, ref.mailboxId));
  /** Stands in for the ingest job: stores the messages. */
  const ingest = (...ids: string[]) =>
    withOrg(db, ref.orgId, async (tx) => {
      for (const messageId of ids) {
        await insertNeedsReview(tx, { mailboxId: ref.mailboxId, messageId, reason: "internal" });
      }
    });
  const revoke = async () => {
    const { connectionVersion } = await read();
    await withOrg(db, ref.orgId, (tx) => markNeedsReauth(tx, ref.mailboxId, connectionVersion));
  };
  const expired = () => gmail.listHistory.mockRejectedValueOnce(new ConnectorError("history_expired"));
  const after = (offset: number) => `after:${Math.floor((connectedAt + offset) / 1000)} -category:promotions`;
  const jobs = (ids: string[]) => ids.map((messageId) => ({ ...ref, messageId }));

  beforeAll(async () => {
    test = await createTestDb();
    db = test.db;
  });
  afterAll(() => test?.drop());

  beforeEach(async () => {
    vi.resetAllMocks();
    listed = ["m1", "m2"];
    gmail.getProfile.mockResolvedValue({ email: "owner@acme.example", historyId: "500" });
    gmail.listMessageIds.mockImplementation(async function* () {
      yield* listed;
    });
    gmail.listHistory.mockResolvedValue({ addedIds: [], historyId: "600" });
    clientFor.mockReturnValue(gmail as Partial<GmailClient> as GmailClient);
    enqueue.mockResolvedValue();

    ref = { orgId: (await createOrg(db, "Acme", masterKey)).orgId, mailboxId: "" };
    ref.mailboxId = (await connect("first-token")).mailboxId;
    connectedAt = (await read()).createdAt.getTime();
    clock = connectedAt + MINUTE;
  });

  it("backfills once, then uses history", async () => {
    expect(await sync()).toEqual({ mode: "backfill", queued: 2 });
    expect(clientFor).toHaveBeenCalledWith("first-token");
    expect(gmail.listMessageIds.mock.calls).toEqual([[after(-7 * DAY)]]);
    expect(gmail.listHistory).not.toHaveBeenCalled();
    expect(enqueue.mock.calls).toEqual([[jobs(["m1", "m2"])]]);
    expect(await read()).toMatchObject({ historyId: "500", backfilledAt: expect.any(Date) });

    await ingest("m1", "m2");
    gmail.listHistory.mockResolvedValueOnce({ addedIds: ["m3"], historyId: "600" });
    expect(await syncAt(3 * MINUTE)).toEqual({ mode: "history", queued: 1 });
    expect(gmail.listHistory.mock.calls).toEqual([["500"]]);
    expect(gmail.listMessageIds).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenLastCalledWith(jobs(["m3"]));
    expect((await read()).historyId).toBe("600");
  });

  it("backfills from before connecting when the first sync comes much later", async () => {
    expect((await syncAt(30 * DAY)).mode).toBe("backfill");
    expect(gmail.listMessageIds.mock.calls).toEqual([[after(-7 * DAY)]]);
  });

  it("skips backfill when BACKFILL_DAYS is 0", async () => {
    gmail.listHistory.mockResolvedValueOnce({ addedIds: ["m3"], historyId: "600" });
    expect(await sync(0)).toEqual({ mode: "history", queued: 1 });
    expect(gmail.listMessageIds).not.toHaveBeenCalled();
    expect(gmail.listHistory).toHaveBeenCalledWith("100");
    expect(await read()).toMatchObject({ historyId: "600", backfilledAt: expect.any(Date) });
  });

  it("a failed enqueue loses nothing", async () => {
    const failure = new Error("redis is down");
    enqueue.mockRejectedValueOnce(failure);
    await expect(sync()).rejects.toBe(failure);
    expect(await pending()).toEqual(["m1", "m2"]);
    expect(await read()).toMatchObject({ historyId: "500", backfilledAt: expect.any(Date) });

    gmail.listHistory.mockResolvedValueOnce({ addedIds: ["m3"], historyId: "600" });
    expect(await syncAt(3 * MINUTE)).toEqual({ mode: "history", queued: 3 });
    expect(enqueue).toHaveBeenLastCalledWith(jobs(["m1", "m2", "m3"]));
    expect(gmail.listMessageIds).toHaveBeenCalledTimes(1);
  });

  it("queues in chunks of 500 and keeps every id pending when a later chunk fails", async () => {
    listed = Array.from({ length: 1001 }, (_, i) => `m${String(i).padStart(4, "0")}`);
    enqueue.mockResolvedValueOnce().mockRejectedValueOnce(new Error("redis is down"));
    await expect(sync()).rejects.toThrow("redis is down");
    expect(await pending()).toEqual(listed);

    enqueue.mockClear();
    expect(await sync()).toEqual({ mode: "history", queued: 1001 });
    expect(enqueue.mock.calls.map(([chunk]) => chunk.length)).toEqual([500, 500, 1]);
    expect(enqueue.mock.calls.flatMap(([chunk]) => chunk)).toEqual(jobs(listed));
  });

  it("saves the ids and the cursor before queueing", async () => {
    enqueue.mockImplementationOnce(async () => {
      expect(await pending()).toEqual(["m1", "m2"]);
      expect((await read()).historyId).toBe("500");
    });
    await sync();
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("recovers from expired history", async () => {
    await sync();
    await ingest("m1", "m2");
    await syncAt(30 * DAY);
    gmail.getProfile.mockResolvedValue({ email: "owner@acme.example", historyId: "900" });
    gmail.listMessageIds.mockImplementationOnce(async function* () {
      // Mail arriving while the list is read must stay ahead of the cursor.
      gmail.getProfile.mockResolvedValue({ email: "owner@acme.example", historyId: "950" });
      yield "m9";
    });
    expired();
    expect(await syncAt(31 * DAY)).toEqual({ mode: "recovery", queued: 1 });
    expect(gmail.listMessageIds).toHaveBeenLastCalledWith(after(29 * DAY));
    expect(enqueue).toHaveBeenLastCalledWith(jobs(["m9"]));
    expect(await read()).toMatchObject({ historyId: "900", lastSyncedAt: new Date(connectedAt + 31 * DAY) });

    await syncAt(31 * DAY + MINUTE);
    expect(gmail.listHistory).toHaveBeenLastCalledWith("900");
  });

  it("does not queue a stored message again after a recovery listing", async () => {
    await sync();
    await ingest("m1");
    listed = ["m1", "m2", "m3"];
    expired();
    expect(await syncAt(20 * DAY)).toEqual({ mode: "recovery", queued: 2 });
    expect(gmail.listMessageIds.mock.calls).toEqual([[after(-7 * DAY)], [after(MINUTE - DAY)]]);
    expect(enqueue).toHaveBeenLastCalledWith(jobs(["m2", "m3"]));
  });

  it("never lists mail from before connecting when BACKFILL_DAYS is 0", async () => {
    await sync(0);
    expired();
    expect((await syncAt(20 * DAY, 0)).mode).toBe("recovery");
    expect(gmail.listMessageIds.mock.calls).toEqual([[after(0)]]);
  });

  it("recovers mail since connecting when history expired before the first sync and BACKFILL_DAYS is 0", async () => {
    expired();
    expect(await syncAt(20 * DAY, 0)).toEqual({ mode: "recovery", queued: 2 });
    expect(gmail.listMessageIds.mock.calls).toEqual([[after(0)]]);
    expect((await read()).historyId).toBe("500");
  });

  it("marks the mailbox needs_reauth on auth_revoked", async () => {
    gmail.getProfile.mockRejectedValueOnce(new ConnectorError("auth_revoked"));
    expect(await sync()).toEqual({ mode: "skipped", queued: 0 });
    expect(await read()).toMatchObject({ status: "needs_reauth", historyId: "100", lastSyncedAt: null });

    clientFor.mockClear();
    gmail.getProfile.mockClear();
    expect(await sync()).toEqual({ mode: "skipped", queued: 0 });
    expect(clientFor).not.toHaveBeenCalled();
    expect(gmail.getProfile).not.toHaveBeenCalled();
  });

  it("marks the mailbox needs_reauth when access is revoked during recovery", async () => {
    await sync();
    expired();
    gmail.getProfile.mockRejectedValueOnce(new ConnectorError("auth_revoked"));
    expect((await syncAt(DAY)).mode).toBe("skipped");
    expect((await read()).status).toBe("needs_reauth");
  });

  it("queues everything unfinished after access was revoked during ingest", async () => {
    listed = ["m1", "m2", "m3", "m4"];
    await sync();
    await ingest("m1", "m3");
    await revoke();
    enqueue.mockClear();
    expect(await syncAt(DAY)).toEqual({ mode: "skipped", queued: 0 });
    expect(await pending()).toEqual(["m2", "m4"]);

    await connect("second-token");
    gmail.listHistory.mockResolvedValueOnce({ addedIds: ["m5"], historyId: "600" });
    expect(await syncAt(3 * DAY)).toEqual({ mode: "history", queued: 3 });
    expect(clientFor).toHaveBeenLastCalledWith("second-token");
    expect(gmail.listHistory).toHaveBeenLastCalledWith("500");
    expect(enqueue.mock.calls).toEqual([[jobs(["m2", "m4", "m5"])]]);
    expect(gmail.listMessageIds.mock.calls).toEqual([[after(-7 * DAY)]]);
  });

  it("backfills again after access was revoked during the listing", async () => {
    gmail.listMessageIds.mockImplementationOnce(async function* () {
      yield "m1";
      throw new ConnectorError("auth_revoked");
    });
    expect(await sync()).toEqual({ mode: "skipped", queued: 0 });
    expect(await pending()).toEqual([]);
    expect(await read()).toMatchObject({ status: "needs_reauth", historyId: "100", backfilledAt: null });

    await connect("second-token");
    expect(await syncAt(20 * DAY)).toEqual({ mode: "backfill", queued: 2 });
    expect(gmail.listMessageIds.mock.calls).toEqual([[after(-7 * DAY)], [after(-7 * DAY)]]);
    expect(enqueue.mock.calls).toEqual([[jobs(["m1", "m2"])]]);
  });

  it("keeps a new connection active when a run with the old token is refused", async () => {
    await sync();
    gmail.listHistory.mockImplementationOnce(async () => {
      await connect("second-token");
      throw new ConnectorError("auth_revoked");
    });
    expect(await syncAt(DAY)).toEqual({ mode: "skipped", queued: 0 });
    expect((await read()).status).toBe("active");

    expect((await syncAt(2 * DAY)).mode).toBe("history");
    expect(clientFor).toHaveBeenLastCalledWith("second-token");
  });

  it("records when the sync started, not when it finished", async () => {
    const started = clock;
    gmail.listMessageIds.mockImplementationOnce(async function* () {
      clock += 10 * MINUTE;
      yield "m1";
    });
    await sync();
    expect((await read()).lastSyncedAt).toEqual(new Date(started));

    const startedAgain = clock;
    gmail.listHistory.mockImplementationOnce(async () => {
      clock += 10 * MINUTE;
      return { addedIds: [], historyId: "600" };
    });
    await sync();
    expect((await read()).lastSyncedAt).toEqual(new Date(startedAgain));
  });

  it("moves the cursor without queueing when there is no new mail", async () => {
    await sync();
    await ingest("m1", "m2");
    enqueue.mockClear();
    expect(await syncAt(3 * MINUTE)).toEqual({ mode: "history", queued: 0 });
    expect(enqueue).not.toHaveBeenCalled();
    expect((await read()).historyId).toBe("600");
  });

  it("passes other Gmail errors through and changes nothing", async () => {
    await sync();
    const before = await read();
    const failure = new ConnectorError("rate_limited");
    gmail.listHistory.mockRejectedValueOnce(failure);
    await expect(syncAt(3 * MINUTE)).rejects.toBe(failure);
    expect(await read()).toEqual(before);
  });

  it("skips an unknown mailbox", async () => {
    expect(await sync(7, { ...ref, mailboxId: randomUUID() })).toEqual({ mode: "skipped", queued: 0 });
    expect(clientFor).not.toHaveBeenCalled();
  });
});
