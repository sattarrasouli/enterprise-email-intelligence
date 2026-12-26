import { randomBytes } from "node:crypto";
import type { SanitizedEmail } from "@eei/core";
import { markSanitized } from "@eei/core/internal";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type Db, type OrgTx, rawDb, withOrg } from "./client.js";
import { upsertMailbox } from "./mailboxes.js";
import { finishIfStored, insertNeedsReview, insertSanitized, messageExists, retryReviewed } from "./messages.js";
import { addPending, listPending } from "./pending.js";
import { messages, pendingMessages } from "./schema.js";
import { expectNoLeak } from "./no-leak.test-util.js";
import { createTestDb, skipDbTests } from "./testing.js";
import { createOrg, getDataKey } from "./vault.js";

describe.skipIf(skipDbTests)("messages", () => {
  let test: Awaited<ReturnType<typeof createTestDb>>;
  let db: Db;
  let orgId: string;
  let mailboxId: string;
  let email: SanitizedEmail;

  const insert = (e: SanitizedEmail) => withOrg(db, orgId, (tx) => insertSanitized(tx, e, "hash-1"));
  const rows = () => withOrg(db, orgId, (tx) => tx.select().from(messages).where(eq(messages.mailboxId, mailboxId)));

  beforeAll(async () => {
    test = await createTestDb();
    db = test.db;
  });
  afterAll(() => test?.drop());

  beforeEach(async () => {
    const masterKey = randomBytes(32);
    orgId = (await createOrg(db, "Acme", masterKey)).orgId;
    ({ mailboxId } = await withOrg(db, orgId, async (tx) =>
      upsertMailbox(
        tx,
        { email: "owner@acme.example", refreshToken: "r", historyId: "1" },
        await getDataKey(tx, masterKey),
      ),
    ));
    email = {
      mailboxId,
      messageId: "m1",
      threadId: "t1",
      from: { display: markSanitized("[PERSON_1]"), domain: "client.example", internal: false },
      to: [{ display: markSanitized("[PERSON_2]"), domain: "acme.example", internal: true }],
      cc: [],
      subject: markSanitized("Order for [PERSON_1]"),
      text: markSanitized("Hello [PERSON_2], it's \"quoted\""),
      receivedAt: "2026-01-02T03:04:05+02:00",
      labels: ["INBOX", "a,b {c}"],
    };
  });

  it("stores a sanitized message", async () => {
    await insert(email);
    expect(await rows()).toEqual([
      expect.objectContaining({
        orgId,
        mailboxId,
        providerMessageId: "m1",
        providerThreadId: "t1",
        status: "sanitized",
        reviewReason: null,
        from: email.from,
        to: email.to,
        cc: [],
        subject: email.subject,
        text: email.text,
        labels: email.labels,
        receivedAt: new Date("2026-01-02T01:04:05Z"),
        contentHash: "hash-1",
      }),
    ]);
  });

  it("stores a message once", async () => {
    await insert(email);
    await insert(email);
    expect(await rows()).toHaveLength(1);
  });

  it("keeps the message out of the error when storing it fails", async () => {
    // Postgres text cannot hold a NUL character.
    const failing = insert({ ...email, text: markSanitized("some body\u0000") });
    const error: unknown = await failing.catch((e: unknown) => e);
    expect(error).toMatchObject({ name: "DbError", code: "22021" });
    expectNoLeak(error, ["some body", "Order for", "client.example", "hash-1"]);
  });

  it("reports whether a message is stored", async () => {
    const exists = (id: string) => withOrg(db, orgId, (tx) => messageExists(tx, mailboxId, id));
    expect(await exists("m1")).toBe(false);
    await insert(email);
    expect(await exists("m1")).toBe(true);
    expect(await exists("m2")).toBe(false);
  });

  it("stores a needs_review message with a reason and no content", async () => {
    const review = { mailboxId, messageId: "m1", threadId: "t1", reason: "tripwire" } as const;
    await withOrg(db, orgId, (tx) => insertNeedsReview(tx, review));
    await withOrg(db, orgId, (tx) => insertNeedsReview(tx, review));
    await withOrg(db, orgId, (tx) => insertNeedsReview(tx, { mailboxId, messageId: "m2", reason: "fetch_failed" }));
    const empty = { from: null, to: null, cc: null, subject: null, text: null };
    const stored = await rows();
    expect(stored).toHaveLength(2);
    expect(stored).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "needs_review", reviewReason: "tripwire", providerThreadId: "t1", ...empty }),
        expect.objectContaining({
          status: "needs_review",
          reviewReason: "fetch_failed",
          providerThreadId: null,
          ...empty,
        }),
      ]),
    );
  });

  describe("retryReviewed", () => {
    const review = (messageId: string, box = mailboxId) =>
      ({ mailboxId: box, messageId, threadId: "t1", reason: "detector_failed" }) as const;
    const store = (...ids: string[]) =>
      withOrg(db, orgId, async (tx) => {
        for (const id of ids) await insertNeedsReview(tx, review(id));
      });
    const retry = (box?: string) => withOrg(db, orgId, (tx) => retryReviewed(tx, box));
    const pending = (org = orgId, box = mailboxId) => withOrg(db, org, (tx) => listPending(tx, box));
    const stored = async () => (await rows()).map((row) => [row.providerMessageId, row.status]).sort();
    const connect = (org: string, address: string, masterKey: Buffer) =>
      withOrg(db, org, async (tx) =>
        upsertMailbox(tx, { email: address, refreshToken: "r", historyId: "1" }, await getDataKey(tx, masterKey)),
      );
    /** Runs `first`, starts `second` while that transaction is open, and commits once `second` waits for it. */
    const overlap = async <T>(first: (tx: OrgTx) => Promise<unknown>, second: () => Promise<T>): Promise<T> => {
      const { waiting } = await withOrg(db, orgId, async (tx) => {
        await first(tx);
        const waiting = second();
        waiting.catch(() => {}); // Reported by the await below.
        await vi.waitFor(async () => {
          const blocked = await rawDb(db).execute(
            sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
          );
          expect(blocked.rows).toHaveLength(1);
        });
        return { waiting };
      });
      return waiting;
    };

    it("makes review messages pending again and leaves sanitized ones alone", async () => {
      await insert(email);
      await store("m2", "m3");
      const before = (await rows()).find((row) => row.providerMessageId === "m1");
      expect(await retry()).toBe(2);
      expect(await rows()).toEqual([before]);
      expect(await pending()).toEqual(["m2", "m3"]);
      expect(await retry()).toBe(0);
    });

    it("can be limited to one mailbox", async () => {
      const masterKey = randomBytes(32);
      const org = (await createOrg(db, "Two", masterKey)).orgId;
      const a = (await connect(org, "a@acme.example", masterKey)).mailboxId;
      const b = (await connect(org, "b@acme.example", masterKey)).mailboxId;
      await withOrg(db, org, async (tx) => {
        await insertNeedsReview(tx, review("m1", a));
        await insertNeedsReview(tx, review("m1", b));
      });
      expect(await withOrg(db, org, (tx) => retryReviewed(tx, a))).toBe(1);
      expect([await pending(org, a), await pending(org, b)]).toEqual([["m1"], []]);
      expect(await withOrg(db, org, (tx) => messageExists(tx, b, "m1"))).toBe(true);
    });

    it("cannot reach another org", async () => {
      await store("m1");
      const other = (await createOrg(db, "Other", randomBytes(32))).orgId;
      expect(await withOrg(db, other, (tx) => retryReviewed(tx))).toBe(0);
      expect(await withOrg(db, other, (tx) => retryReviewed(tx, mailboxId))).toBe(0);
      expect(await stored()).toEqual([["m1", "needs_review"]]);
      expect(await pending()).toEqual([]);
    });

    it("keeps everything when its transaction rolls back", async () => {
      await store("m1", "m2");
      const failing = withOrg(db, orgId, async (tx) => {
        expect(await retryReviewed(tx)).toBe(2);
        throw new Error("boom");
      });
      await expect(failing).rejects.toThrow("boom");
      expect(await stored()).toEqual([["m1", "needs_review"], ["m2", "needs_review"]]);
      expect(await pending()).toEqual([]);
    });

    // An ingest job can still be running for a message that another run of the job sent to review.
    it("loses nothing when a job finishes the message while it is being retried", async () => {
      await store("m1");
      await overlap((tx) => retryReviewed(tx), () => insert(email));
      // The id left pending is removed when its job finds the message stored.
      expect(await stored()).toEqual([["m1", "sanitized"]]);
      expect(await withOrg(db, orgId, (tx) => finishIfStored(tx, mailboxId, "m1"))).toBe(true);
      expect(await pending()).toEqual([]);
      expect(await rows()).toHaveLength(1);
    });

    const pendingToo = () =>
      withOrg(db, orgId, (tx) => tx.insert(pendingMessages).values({ mailboxId, providerMessageId: "m1" }));

    it.each([
      ["storing it", (tx: OrgTx) => insertSanitized(tx, email, "hash-1")],
      ["dropping its pending id", (tx: OrgTx) => finishIfStored(tx, mailboxId, "m1")],
    ])("keeps the message pending when a job is %s first", async (_name, job) => {
      await store("m1");
      await pendingToo();
      expect(await overlap(job, () => retry())).toBe(1);
      expect(await stored()).toEqual([]);
      expect(await pending()).toEqual(["m1"]);
    });

    it("holds the pending id, so a job that comes second finds the message unfinished", async () => {
      await store("m1");
      await pendingToo();
      const found = await overlap(
        (tx) => retryReviewed(tx),
        () => withOrg(db, orgId, (tx) => finishIfStored(tx, mailboxId, "m1")),
      );
      expect(found).toBe(false);
      expect(await pending()).toEqual(["m1"]);
    });
  });

  it("finishIfStored removes the id of a stored message only", async () => {
    const finish = (id: string) => withOrg(db, orgId, (tx) => finishIfStored(tx, mailboxId, id));
    await withOrg(db, orgId, (tx) => addPending(tx, mailboxId, ["m1", "m2"]));
    await withOrg(db, orgId, (tx) =>
      tx.insert(messages).values({ mailboxId, providerMessageId: "m1", status: "needs_review", reviewReason: "internal" }),
    );
    expect([await finish("m1"), await finish("m2")]).toEqual([true, false]);
    expect(await withOrg(db, orgId, (tx) => listPending(tx, mailboxId))).toEqual(["m2"]);
  });

  it.each(["subject", "text", "from", "to", "cc"] as const)(
    "refuses %s on a needs_review row at the database",
    async (column) => {
      const row = {
        mailboxId,
        providerMessageId: "m1",
        status: "needs_review" as const,
        reviewReason: "internal" as const,
        [column]: email[column],
      };
      await expect(withOrg(db, orgId, (tx) => tx.insert(messages).values(row))).rejects.toMatchObject({
        name: "DbError",
        code: "23514",
        constraint: "messages_needs_review_has_no_content_check",
      });
    },
  );
});
