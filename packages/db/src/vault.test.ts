import { randomBytes } from "node:crypto";
import { ThreadTokens } from "@eei/pii";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Db, rawDb, withOrg } from "./client.js";
import { upsertMailbox } from "./mailboxes.js";
import { createTestDb, skipDbTests } from "./testing.js";
import { createOrg, getDataKey, loadTokens, lockThread, saveTokens } from "./vault.js";

describe.skipIf(skipDbTests)("pii vault", () => {
  const masterKey = randomBytes(32);
  let test: Awaited<ReturnType<typeof createTestDb>>;
  let db: Db;
  let orgId: string;
  let key: Buffer;
  let mailboxId: string;

  const load = (threadId: string) => withOrg(db, orgId, (tx) => loadTokens(tx, mailboxId, threadId, key));
  const save = (threadId: string, tokens: ThreadTokens) =>
    withOrg(db, orgId, (tx) => saveTokens(tx, mailboxId, threadId, tokens, key));
  const rawRows = async (tables: string[]) => {
    const all = [];
    for (const table of tables) all.push(...(await rawDb(db).execute(sql`select * from ${sql.identifier(table)}`)).rows);
    return all;
  };

  beforeAll(async () => {
    test = await createTestDb();
    db = test.db;
    orgId = (await createOrg(db, "Acme", masterKey)).orgId;
    key = await withOrg(db, orgId, (tx) => getDataKey(tx, masterKey));
    const input = { email: "owner@acme.example", refreshToken: "refresh-secret", historyId: "1" };
    mailboxId = (await withOrg(db, orgId, (tx) => upsertMailbox(tx, input, key))).mailboxId;
  });
  afterAll(() => test?.drop());

  it("starts a new thread with no tokens", async () => {
    expect((await load("unknown")).entries()).toEqual([]);
  });

  it("round-trips tokens and replaces them on the next save", async () => {
    const tokens = new ThreadTokens();
    tokens.tokenFor("PERSON", "Marco Rossi");
    await save("t1", tokens);
    const loaded = await load("t1");
    expect(loaded.entries()).toEqual(tokens.entries());
    loaded.tokenFor("PERSON", "Anna Bianchi");
    await save("t1", loaded);
    expect((await load("t1")).entries()).toEqual(loaded.entries());
    expect((await load("t2")).entries()).toEqual([]);
  });

  it("stores no plaintext token values or refresh token", async () => {
    const tokens = new ThreadTokens();
    tokens.tokenFor("PERSON", "Marco Rossi");
    await save("t3", tokens);
    const rows = await rawRows(["pii_vault", "mailboxes"]);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain("Marco Rossi");
    expect(dump).not.toContain("refresh-secret");
  });

  it("refuses tokens copied to another thread", async () => {
    await save("t4", new ThreadTokens());
    await rawDb(db).execute(sql`update pii_vault set provider_thread_id = 't5' where provider_thread_id = 't4'`);
    await expect(load("t5")).rejects.toThrow("decrypt failed");
  });

  it("serializes work on one thread but not on different threads", async () => {
    const events: string[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked = () => {};
    const firstHasLock = new Promise<void>((resolve) => (locked = resolve));

    const first = withOrg(db, orgId, async (tx) => {
      await lockThread(tx, mailboxId, "t1");
      locked();
      await held;
      events.push("first done");
    });
    await firstHasLock;
    const second = withOrg(db, orgId, async (tx) => {
      await lockThread(tx, mailboxId, "t1");
      events.push("second locked");
    });
    await withOrg(db, orgId, async (tx) => {
      await lockThread(tx, mailboxId, "other");
      events.push("other locked");
    });
    const waitingLocks = sql`
      select 1 from pg_locks where locktype = 'advisory' and not granted
        and database = (select oid from pg_database where datname = current_database())`;
    await expect.poll(async () => (await rawDb(db).execute(waitingLocks)).rows.length).toBe(1);
    release();
    await Promise.all([first, second]);
    expect(events).toEqual(["other locked", "first done", "second locked"]);
  });
});
