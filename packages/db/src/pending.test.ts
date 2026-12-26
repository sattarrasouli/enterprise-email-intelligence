import { randomBytes } from "node:crypto";
import type { SanitizedEmail } from "@eei/core";
import { markSanitized } from "@eei/core/internal";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type Db, type OrgTx, rawDb, withOrg } from "./client.js";
import { upsertMailbox } from "./mailboxes.js";
import { insertNeedsReview, insertNeedsReviewIfPending, insertSanitized, messageExists } from "./messages.js";
import { addPending, listPending, removePending } from "./pending.js";
import { messages, pendingMessages } from "./schema.js";
import { createTestDb, skipDbTests } from "./testing.js";
import { createOrg, getDataKey } from "./vault.js";

describe.skipIf(skipDbTests)("pending messages", () => {
  let test: Awaited<ReturnType<typeof createTestDb>>;
  let db: Db;
  let orgId: string;
  let mailboxId: string;

  const add = (ids: string[]) => withOrg(db, orgId, (tx) => addPending(tx, mailboxId, ids));
  const list = () => withOrg(db, orgId, (tx) => listPending(tx, mailboxId));
  const review = (messageId: string) => ({ mailboxId, messageId, reason: "internal" }) as const;
  const sanitized = (messageId: string): SanitizedEmail => ({
    mailboxId,
    messageId,
    threadId: "t1",
    from: { display: markSanitized("[PERSON_1]"), domain: "client.example", internal: false },
    to: [],
    cc: [],
    subject: markSanitized("Hello"),
    text: markSanitized("Hello"),
    receivedAt: "2026-01-02T03:04:05Z",
    labels: [],
  });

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
  });

  it("lists pending ids oldest first, each once", async () => {
    await add(["m5", "m5"]);
    await add(["m2", "m1", "m5"]);
    expect(await list()).toEqual(["m5", "m1", "m2"]);
  });

  it("accepts no ids", async () => {
    await add([]);
    expect(await list()).toEqual([]);
  });

  it("keeps ids with array syntax characters exact", async () => {
    await add(['a,"b\\', "{c}", "NULL"]);
    expect((await list()).toSorted()).toEqual(['a,"b\\', "{c}", "NULL"].toSorted());
  });

  it("ignores ids of stored messages", async () => {
    await withOrg(db, orgId, (tx) => insertNeedsReview(tx, review("m1")));
    await add(["m1", "m2"]);
    expect(await list()).toEqual(["m2"]);
  });

  it("adds more ids at once than Postgres allows bind parameters", async () => {
    await add(Array.from({ length: 70_000 }, (_, i) => `m${i}`));
    expect(await list()).toHaveLength(70_000);
  });

  it("removes one id", async () => {
    await add(["m1", "m2"]);
    await withOrg(db, orgId, (tx) => removePending(tx, mailboxId, "m1"));
    expect(await list()).toEqual(["m2"]);
  });

  it.each([
    ["sanitized", (id: string) => withOrg(db, orgId, (tx) => insertSanitized(tx, sanitized(id), "hash"))],
    ["needs_review", (id: string) => withOrg(db, orgId, (tx) => insertNeedsReview(tx, review(id)))],
  ])("storing a %s message removes its id, also when it was stored before", async (_, store) => {
    await add(["m1", "m2"]);
    await store("m1");
    expect(await list()).toEqual(["m2"]);

    await withOrg(db, orgId, async (tx) => {
      await tx.insert(pendingMessages).values({ mailboxId, providerMessageId: "m1" });
    });
    await store("m1");
    expect(await list()).toEqual(["m2"]);
  });

  it.each([
    ["sanitized", (tx: OrgTx) => insertSanitized(tx, sanitized("m1"), "hash")],
    ["needs_review", (tx: OrgTx) => insertNeedsReview(tx, review("m1"))],
  ])("keeps the id when storing a %s message rolls back", async (_, store) => {
    await add(["m1"]);
    const failing = withOrg(db, orgId, async (tx) => {
      await store(tx);
      expect(await listPending(tx, mailboxId)).toEqual([]);
      throw new Error("boom");
    });
    await expect(failing).rejects.toThrow("boom");
    expect(await list()).toEqual(["m1"]);
    expect(await withOrg(db, orgId, (tx) => messageExists(tx, mailboxId, "m1"))).toBe(false);
  });

  describe("insertNeedsReviewIfPending", () => {
    const reviewIfPending = (id: string) => withOrg(db, orgId, (tx) => insertNeedsReviewIfPending(tx, review(id)));
    const statuses = async () =>
      (await withOrg(db, orgId, (tx) => tx.select().from(messages).where(eq(messages.mailboxId, mailboxId)))).map(
        (row) => [row.providerMessageId, row.status, row.reviewReason],
      );
    /** Until a transaction of this database waits for another one's lock. */
    const untilBlocked = () =>
      vi.waitFor(async () => {
        const { rows } = await rawDb(db).execute(
          sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        );
        expect(rows).toHaveLength(1);
      });
    /** Runs `first`, starts `second` while that transaction is open, and commits once `second` waits. */
    const overlap = async <A, B>(first: (tx: OrgTx) => Promise<A>, second: () => Promise<B>) => {
      let waiting: Promise<B> | undefined;
      const result = await withOrg(db, orgId, async (tx) => {
        const value = await first(tx);
        waiting = second();
        waiting.catch(() => {}); // Reported by the await below.
        await untilBlocked();
        return value;
      });
      return [result, await waiting] as const;
    };

    it("stores a review row for a pending message, once", async () => {
      await add(["m1", "m2"]);
      expect(await reviewIfPending("m1")).toBe(true);
      expect(await reviewIfPending("m1")).toBe(false);
      expect(await statuses()).toEqual([["m1", "needs_review", "internal"]]);
      expect(await list()).toEqual(["m2"]);
    });

    it("does nothing for a message that is not pending", async () => {
      expect(await reviewIfPending("m1")).toBe(false);
      expect(await statuses()).toEqual([]);
    });

    it("waits for a store in progress and then does nothing", async () => {
      await add(["m1"]);
      const [, written] = await overlap(
        (tx) => insertSanitized(tx, sanitized("m1"), "hash"),
        () => reviewIfPending("m1"),
      );
      expect(written).toBe(false);
      expect(await statuses()).toEqual([["m1", "sanitized", null]]);
    });

    it("makes a later store wait, then keeps the review row", async () => {
      await add(["m1"]);
      const [written] = await overlap(
        (tx) => insertNeedsReviewIfPending(tx, review("m1")),
        () => withOrg(db, orgId, (tx) => insertSanitized(tx, sanitized("m1"), "hash")),
      );
      expect(written).toBe(true);
      expect(await statuses()).toEqual([["m1", "needs_review", "internal"]]);
      expect(await list()).toEqual([]);
    });

    it.each([
      ["insertSanitized", (tx: OrgTx) => insertSanitized(tx, sanitized("m1"), "hash")],
      ["insertNeedsReview", (tx: OrgTx) => insertNeedsReview(tx, review("m1"))],
    ])("cannot deadlock with %s", async (_name, store) => {
      await add(["m1"]);
      // The two steps of insertNeedsReviewIfPending, with the store starting between them.
      await withOrg(db, orgId, async (tx) => {
        await tx
          .select()
          .from(pendingMessages)
          .where(and(eq(pendingMessages.mailboxId, mailboxId), eq(pendingMessages.providerMessageId, "m1")))
          .for("update");
        const storing = withOrg(db, orgId, store);
        storing.catch(() => {});
        await untilBlocked();
        await insertNeedsReview(tx, { ...review("m1"), reason: "tripwire" });
        return { storing };
      }).then(({ storing }) => storing);
      expect(await statuses()).toEqual([["m1", "needs_review", "tripwire"]]);
    });
  });
});
