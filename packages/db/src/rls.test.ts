import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Db, migrateDb, rawDb, withOrg } from "./client.js";
import { DbError } from "./errors.js";
import { findMailboxByEmail, getMailbox, listActiveMailboxes, markNeedsReauth, upsertMailbox } from "./mailboxes.js";
import { insertNeedsReview, messageExists } from "./messages.js";
import { addPending, listPending, removePending } from "./pending.js";
import { auditLog, mailboxes, messages, orgs, pendingMessages, piiVault } from "./schema.js";
import { expectNoLeak } from "./no-leak.test-util.js";
import { createTestDb, skipDbTests } from "./testing.js";
import { createOrg, getDataKey, loadTokens, saveTokens } from "./vault.js";

const masterKey = randomBytes(32);

async function currentOrgSetting(db: Db): Promise<unknown> {
  const res = await rawDb(db).execute(sql`select current_setting('app.org_id', true) as org_id`);
  return res.rows[0]?.org_id;
}

async function currentRole(db: Db): Promise<unknown> {
  return (await rawDb(db).execute(sql`select current_user as role`)).rows[0]?.role;
}

/** Every entry point that connects must fail with a coded DbError that does not hold the URL's password. */
async function expectConnectionErrors(url: string, code: RegExp): Promise<void> {
  const db = createDb(url);
  const attempts = [
    () => withOrg(db, randomUUID(), async () => {}),
    () => createOrg(db, "Org", masterKey),
    () => listActiveMailboxes(db),
    () => findMailboxByEmail(db, "owner@acme.example"),
    () => migrateDb(url),
  ];
  try {
    for (const attempt of attempts) {
      const error: unknown = await attempt().then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(DbError);
      expect((error as DbError).code).toMatch(code);
      expectNoLeak(error, ["url-secret"]);
    }
  } finally {
    await db.close();
  }
}

describe.skipIf(skipDbTests)("row-level security", () => {
  let test: Awaited<ReturnType<typeof createTestDb>>;
  let db: Db;
  let orgA: string;
  let orgB: string;
  let keyA: Buffer;
  let keyB: Buffer;
  let mailboxOfA: string;
  let mailboxOfB: string;

  const connect = async (orgId: string, key: Buffer, email: string) => {
    const input = { email, refreshToken: "refresh-secret", historyId: "100" };
    return (await withOrg(db, orgId, (tx) => upsertMailbox(tx, input, key))).mailboxId;
  };

  beforeAll(async () => {
    test = await createTestDb();
    db = test.db;
    orgA = (await createOrg(db, "Org A", masterKey)).orgId;
    orgB = (await createOrg(db, "Org B", masterKey)).orgId;
    keyA = await withOrg(db, orgA, (tx) => getDataKey(tx, masterKey));
    keyB = await withOrg(db, orgB, (tx) => getDataKey(tx, masterKey));
    mailboxOfA = await connect(orgA, keyA, "owner@org-a.example");
    mailboxOfB = await connect(orgB, keyB, "owner@org-b.example");
    await withOrg(db, orgA, async (tx) => {
      await insertNeedsReview(tx, { mailboxId: mailboxOfA, messageId: "m1", reason: "internal" });
      await addPending(tx, mailboxOfA, ["p1"]);
      await saveTokens(tx, mailboxOfA, "t1", await loadTokens(tx, mailboxOfA, "t1", keyA), keyA);
    });
  });
  afterAll(() => test?.drop());

  it("hides one org's rows from another", async () => {
    const seen = await withOrg(db, orgB, (tx) => getMailbox(tx, mailboxOfA, keyB));
    expect(seen).toBeNull();
    expect(await withOrg(db, orgB, (tx) => messageExists(tx, mailboxOfA, "m1"))).toBe(false);
  });

  it("limits every table to the current org", async () => {
    const orgIdsSeen = (orgId: string) =>
      withOrg(db, orgId, async (tx) => ({
        orgs: (await tx.select({ id: orgs.id }).from(orgs)).map((r) => r.id),
        mailboxes: (await tx.select({ id: mailboxes.orgId }).from(mailboxes)).map((r) => r.id),
        messages: (await tx.select({ id: messages.orgId }).from(messages)).map((r) => r.id),
        pending: (await tx.select({ id: pendingMessages.orgId }).from(pendingMessages)).map((r) => r.id),
        vault: (await tx.select({ id: piiVault.orgId }).from(piiVault)).map((r) => r.id),
        audit: (await tx.select({ id: auditLog.orgId }).from(auditLog)).map((r) => r.id),
      }));
    expect(await orgIdsSeen(orgA)).toEqual({
      orgs: [orgA], mailboxes: [orgA], messages: [orgA], pending: [orgA], vault: [orgA], audit: [orgA],
    });
    expect(await orgIdsSeen(orgB)).toEqual({
      orgs: [orgB], mailboxes: [orgB], messages: [], pending: [], vault: [], audit: [orgB],
    });
  });

  it("has row security enabled on every table", async () => {
    const res = await rawDb(db).execute(
      sql`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity`,
    );
    expect(res.rows).toEqual([]);
  });

  it("rejects writing a row for another org", async () => {
    const row = { orgId: orgA, email: "x@org-a.example", sealedRefreshToken: "sealed", historyId: 1n };
    await expect(withOrg(db, orgB, (tx) => tx.insert(mailboxes).values(row))).rejects.toMatchObject({ name: "DbError", code: "42501" });
  });

  it("does not change another org's rows", async () => {
    await withOrg(db, orgB, (tx) => markNeedsReauth(tx, mailboxOfA, 1));
    const own = await withOrg(db, orgA, (tx) => getMailbox(tx, mailboxOfA, keyA));
    expect(own?.status).toBe("active");

    expect(await withOrg(db, orgB, (tx) => listPending(tx, mailboxOfA))).toEqual([]);
    await withOrg(db, orgB, (tx) => removePending(tx, mailboxOfA, "p1"));
    expect(await withOrg(db, orgA, (tx) => listPending(tx, mailboxOfA))).toEqual(["p1"]);
  });

  it("rejects a message, pending or vault row that points at another org's mailbox", async () => {
    await expect(
      withOrg(db, orgB, (tx) => insertNeedsReview(tx, { mailboxId: mailboxOfA, messageId: "m2", reason: "internal" })),
    ).rejects.toMatchObject({ name: "DbError", code: "23503" });
    await expect(withOrg(db, orgB, (tx) => addPending(tx, mailboxOfA, ["m2"]))).rejects.toMatchObject({
      name: "DbError",
      code: "23503",
    });
    await expect(
      withOrg(db, orgB, async (tx) =>
        saveTokens(tx, mailboxOfA, "t2", await loadTokens(tx, mailboxOfA, "t2", keyB), keyB),
      ),
    ).rejects.toMatchObject({ name: "DbError", code: "23503" });
  });

  it("shows nothing to the app role when no org is set", async () => {
    const rows = await rawDb(db).transaction(async (tx) => {
      await tx.execute(sql`set local role eei_app`);
      return tx.select().from(mailboxes);
    });
    expect(rows).toEqual([]);
  });

  it("does not leak the org setting to the next pooled query", async () => {
    await withOrg(db, orgA, async () => {});
    const orgId = await currentOrgSetting(db);
    expect(orgId || null).toBeNull();
    expect(await currentRole(db)).not.toBe("eei_app");
  });

  it("rolls back and resets the connection when the callback throws", async () => {
    await expect(
      withOrg(db, orgA, async (tx) => {
        await insertNeedsReview(tx, { mailboxId: mailboxOfA, messageId: "rolled-back", reason: "internal" });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect((await currentOrgSetting(db)) || null).toBeNull();
    expect(await currentRole(db)).not.toBe("eei_app");
    expect(await withOrg(db, orgA, (tx) => messageExists(tx, mailboxOfA, "rolled-back"))).toBe(false);
  });

  it("passes the callback's own error through, even when the connection is lost too", async () => {
    const own = new Error("boom");
    const other = createDb(test.url);
    try {
      const failed = withOrg(other, orgA, async (tx) => {
        const { rows } = await tx.execute(sql`select pg_backend_pid() as pid`);
        await rawDb(db).execute(sql`select pg_terminate_backend(${rows[0]?.pid}::int)`);
        await new Promise((resolve) => setTimeout(resolve, 100));
        throw own;
      });
      expect(await failed.catch((e: unknown) => e)).toBe(own);
    } finally {
      await other.close();
    }
  });

  it("reports a refused login without the URL", async () => {
    const url = new URL(test.url);
    url.username = "nobody_here";
    url.password = "url-secret";
    await expectConnectionErrors(url.href, /^28/);
  });

  it("rejects an org id that is not a UUID", async () => {
    await expect(withOrg(db, "", async () => {})).rejects.toThrow();
  });

  it("lists active mailboxes across orgs, as ids only", async () => {
    const expected = [
      { orgId: orgA, mailboxId: mailboxOfA },
      { orgId: orgB, mailboxId: mailboxOfB },
    ];
    const listed = await listActiveMailboxes(db);
    expect(listed).toHaveLength(2);
    expect(listed).toEqual(expect.arrayContaining(expected));
    await withOrg(db, orgB, (tx) => markNeedsReauth(tx, mailboxOfB, 1));
    expect(await listActiveMailboxes(db)).toEqual([expected[0]]);
  });

  it("gives each org its own data key and refuses the wrong master key", async () => {
    expect(keyA.equals(keyB)).toBe(false);
    await expect(withOrg(db, orgA, (tx) => getDataKey(tx, randomBytes(32)))).rejects.toThrow("decrypt failed");
    await expect(withOrg(db, randomUUID(), (tx) => getDataKey(tx, masterKey))).rejects.toThrow("org not found");
  });

  it("survives losing a connection in the middle of a transaction", async () => {
    const other = createDb(test.url);
    try {
      await expect(
        withOrg(other, orgA, async (tx) => {
          const { rows } = await tx.execute(sql`select pg_backend_pid() as pid`);
          await rawDb(db).execute(sql`select pg_terminate_backend(${rows[0]?.pid}::int)`);
          await new Promise((resolve) => setTimeout(resolve, 100));
          await tx.execute(sql`select 1`);
        }),
      ).rejects.toMatchObject({ name: "DbError", code: expect.any(String) });
      expect(await withOrg(other, orgA, async () => "ok")).toBe("ok");
    } finally {
      await other.close();
    }
  });

  it("migrates several test databases at the same time", async () => {
    const extra = await Promise.all([createTestDb(), createTestDb(), createTestDb()]);
    expect(new Set(extra.map((t) => t.url)).size).toBe(3);
    await Promise.all(extra.map((t) => t.drop()));
  });
});

describe("connection failures", () => {
  it("reports an unreachable server without the URL", async () => {
    await expectConnectionErrors("postgres://user:url-secret@127.0.0.1:1/db", /^ECONNREFUSED$/);
  });

  it("reports a malformed URL without repeating it", async () => {
    await expectConnectionErrors("postgres://user:url-secret@127.0.0.1:notaport/db", /./);
  });
});

describe("createTestDb without a database URL", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("throws, and does not skip suites under CI", async () => {
    vi.stubEnv("EEI_TEST_DATABASE_URL", undefined);
    vi.stubEnv("CI", "true");
    vi.resetModules();
    const testing = await import("./testing.js");
    expect(testing.skipDbTests).toBe(false);
    await expect(testing.createTestDb()).rejects.toThrow("EEI_TEST_DATABASE_URL is not set");
  });

  it("skips suites outside CI", async () => {
    vi.stubEnv("EEI_TEST_DATABASE_URL", undefined);
    vi.stubEnv("CI", undefined);
    vi.resetModules();
    expect((await import("./testing.js")).skipDbTests).toBe(true);
  });
});
