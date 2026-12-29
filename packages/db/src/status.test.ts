import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, type Db, withOrg } from "./client.js";
import { advanceCursor, markNeedsReauth, upsertMailbox } from "./mailboxes.js";
import { insertNeedsReview } from "./messages.js";
import { addPending } from "./pending.js";
import { checkDatabase, mailboxStatus } from "./status.js";
import { createTestDb, skipDbTests } from "./testing.js";
import { createOrg, getDataKey, listOrgIds } from "./vault.js";

const masterKey = randomBytes(32);

describe.skipIf(skipDbTests)("database status", () => {
  let test: Awaited<ReturnType<typeof createTestDb>>;
  let db: Db;
  let admin: pg.Client;

  beforeAll(async () => {
    test = await createTestDb();
    db = test.db;
    admin = new pg.Client({ connectionString: test.url });
    await admin.connect();
  });
  afterAll(async () => {
    await admin?.end();
    await test?.drop();
  });
  beforeEach(() => admin.query("truncate orgs cascade"));

  const connect = (orgId: string, email: string) =>
    withOrg(db, orgId, async (tx) =>
      upsertMailbox(tx, { email, refreshToken: "token", historyId: "1" }, await getDataKey(tx, masterKey)),
    );

  it("lists every org", async () => {
    expect(await listOrgIds(db)).toEqual([]);
    const a = await createOrg(db, "A", masterKey);
    const b = await createOrg(db, "B", masterKey);
    expect((await listOrgIds(db)).sort()).toEqual([a.orgId, b.orgId].sort());
  });

  it("counts the messages of each mailbox and returns no address", async () => {
    const { orgId: orgA } = await createOrg(db, "A", masterKey);
    const { orgId: orgB } = await createOrg(db, "B", masterKey);
    const { mailboxId: busy } = await connect(orgA, "busy@acme.example");
    const { mailboxId: idle } = await connect(orgB, "idle@acme.example");
    const syncedAt = new Date("2026-01-02T03:04:05Z");
    await withOrg(db, orgA, async (tx) => {
      await advanceCursor(tx, busy, "2", syncedAt);
      await insertNeedsReview(tx, { mailboxId: busy, messageId: "a1", reason: "tripwire" });
      await insertNeedsReview(tx, { mailboxId: busy, messageId: "a2", reason: "tripwire" });
      await insertNeedsReview(tx, { mailboxId: busy, messageId: "a3", reason: "internal" });
      await addPending(tx, busy, ["a4", "a5"]);
    });
    await admin.query(
      "insert into messages (org_id, mailbox_id, provider_message_id, status) values ($1, $2, 'a6', 'sanitized')",
      [orgA, busy],
    );
    await withOrg(db, orgB, (tx) => markNeedsReauth(tx, idle, 1));

    const status = await mailboxStatus(db);
    expect(status).toHaveLength(2);
    expect(status).toEqual(
      expect.arrayContaining([
        {
          orgId: orgA,
          mailboxId: busy,
          status: "active",
          lastSyncedAt: syncedAt,
          messages: [
            { status: "needs_review", reviewReason: "internal", count: 1 },
            { status: "needs_review", reviewReason: "tripwire", count: 2 },
            { status: "sanitized", reviewReason: null, count: 1 },
          ],
          pending: 2,
          analyzed: [],
        },
        { orgId: orgB, mailboxId: idle, status: "needs_reauth", lastSyncedAt: null, messages: [], pending: 0, analyzed: [] },
      ]),
    );
    expect(JSON.stringify(status)).not.toContain("acme.example");
  });

  describe("checkDatabase", () => {
    let other: Awaited<ReturnType<typeof createTestDb>>;
    let otherAdmin: pg.Client;
    beforeEach(async () => {
      other = await createTestDb();
      otherAdmin = new pg.Client({ connectionString: other.url });
      await otherAdmin.connect();
      return async () => {
        await otherAdmin.end();
        await other.drop();
      };
    });

    it("accepts a migrated database used by its owner", async () => {
      expect(await checkDatabase(other.db)).toBe("ok");
    });

    it("reports an empty database", async () => {
      await otherAdmin.query("drop schema public cascade; drop schema drizzle cascade; create schema public");
      expect(await checkDatabase(other.db)).toBe("not_migrated");
    });

    it("reports a missing later migration, even one that adds no table", async () => {
      await otherAdmin.query(
        "delete from drizzle.__drizzle_migrations where created_at = (select max(created_at) from drizzle.__drizzle_migrations)",
      );
      expect(await checkDatabase(other.db)).toBe("not_migrated");
    });

    it("reports a login role that does not own the tables", async () => {
      const role = `eei_test_${randomBytes(6).toString("hex")}`;
      await otherAdmin.query(`create role ${role} login password 'invented'; grant eei_app to ${role}`);
      const url = new URL(other.url);
      url.username = role;
      url.password = "invented";
      const guest = createDb(url.href);
      try {
        expect(await checkDatabase(guest)).toBe("not_owner");
      } finally {
        await guest.close();
        await otherAdmin.query(`drop role ${role}`);
      }
    });
  });
});
