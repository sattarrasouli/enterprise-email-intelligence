import { randomBytes } from "node:crypto";
import type { SanitizedEmail } from "@eei/core";
import { markSanitized } from "@eei/core/internal";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Db, withOrg } from "./client.js";
import { upsertMailbox } from "./mailboxes.js";
import { insertNeedsReview, insertSanitized, messageExists } from "./messages.js";
import { messages } from "./schema.js";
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
