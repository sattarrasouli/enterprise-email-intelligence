import { randomBytes } from "node:crypto";
import * as pii from "@eei/pii";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type Db, withOrg } from "./client.js";
import { advanceCursor, findMailboxByEmail, getMailbox, markBackfilled, markNeedsReauth, upsertMailbox } from "./mailboxes.js";
import { auditLog } from "./schema.js";
import { expectNoLeak } from "./no-leak.test-util.js";
import { createTestDb, skipDbTests } from "./testing.js";
import { createOrg, getDataKey } from "./vault.js";

vi.mock("@eei/pii", { spy: true });

const masterKey = randomBytes(32);

describe.skipIf(skipDbTests)("mailboxes", () => {
  let test: Awaited<ReturnType<typeof createTestDb>>;
  let db: Db;
  let orgId: string;
  let key: Buffer;
  let mailboxId: string;

  const upsert = (input: { refreshToken: string; historyId: string }) =>
    withOrg(db, orgId, (tx) => upsertMailbox(tx, { email: "owner@acme.example", ...input }, key));
  const read = async () => {
    const mailbox = await withOrg(db, orgId, (tx) => getMailbox(tx, mailboxId, key));
    if (!mailbox) throw new Error("mailbox missing");
    return mailbox;
  };
  const backfilled = () => withOrg(db, orgId, (tx) => markBackfilled(tx, mailboxId));
  const needsReauth = (version: number) => withOrg(db, orgId, (tx) => markNeedsReauth(tx, mailboxId, version));
  const advance = (historyId: string, at = new Date()) =>
    withOrg(db, orgId, (tx) => advanceCursor(tx, mailboxId, historyId, at));

  beforeAll(async () => {
    test = await createTestDb();
    db = test.db;
  });
  afterAll(() => test?.drop());

  beforeEach(async () => {
    orgId = (await createOrg(db, "Acme", masterKey)).orgId;
    key = await withOrg(db, orgId, (tx) => getDataKey(tx, masterKey));
    mailboxId = (await upsert({ refreshToken: "refresh-secret", historyId: "100" })).mailboxId;
  });

  it("returns a newly connected mailbox", async () => {
    expect(await read()).toEqual({
      mailboxId,
      email: "owner@acme.example",
      refreshToken: "refresh-secret",
      historyId: "100",
      status: "active",
      connectionVersion: 1,
      canModify: false,
      settings: { digest: true, digestTime: "07:30", timeZone: "Europe/Rome", language: "en" },
      createdAt: expect.any(Date),
      backfilledAt: null,
      lastSyncedAt: null,
    });
  });

  it("moves the cursor forward and records the sync time", async () => {
    const at = new Date("2026-01-02T03:04:05.678Z");
    await advance("200", at);
    expect(await read()).toMatchObject({ historyId: "200", lastSyncedAt: at });
  });

  it("never moves the cursor backwards", async () => {
    await advance("200");
    await advance("150");
    expect((await read()).historyId).toBe("200");
  });

  it("keeps history ids beyond 2^53 exact", async () => {
    await advance("9007199254740993");
    expect((await read()).historyId).toBe("9007199254740993");
  });

  it("rejects a history id that is not a decimal number", async () => {
    await expect(advance("")).rejects.toThrow();
    await expect(advance("0x10")).rejects.toThrow();
    await expect(upsert({ refreshToken: "r", historyId: "-1" })).rejects.toThrow();
  });

  it("keeps the address and sealed token out of the error when connecting fails", async () => {
    const failing = upsert({ refreshToken: "refresh-secret", historyId: "99999999999999999999" });
    const error: unknown = await failing.catch((e: unknown) => e);
    const sealed = vi.mocked(pii.sealSecret).mock.results.at(-1)?.value;
    expect(sealed).toEqual(expect.any(String));
    expect(error).toMatchObject({ name: "DbError", code: "22003" });
    expectNoLeak(error, ["owner@acme.example", sealed as string, "refresh-secret", "99999999999999999999"]);
  });

  it("marks a mailbox as backfilled", async () => {
    await backfilled();
    expect((await read()).backfilledAt).toBeInstanceOf(Date);
  });

  it("needing re-auth keeps the backfill mark", async () => {
    await backfilled();
    await needsReauth(1);
    expect(await read()).toMatchObject({ status: "needs_reauth", backfilledAt: expect.any(Date) });
  });

  it("reconnecting a mailbox replaces its token and reactivates it", async () => {
    await advance("200");
    await needsReauth(1);
    const again = await upsert({ refreshToken: "new", historyId: "1" });
    expect(again.mailboxId).toBe(mailboxId);
    expect(await read()).toMatchObject({ status: "active", refreshToken: "new", historyId: "200" });
  });

  it("reconnecting bumps the connection version", async () => {
    await upsert({ refreshToken: "new", historyId: "1" });
    expect((await read()).connectionVersion).toBe(2);
    await upsert({ refreshToken: "newer", historyId: "1" });
    expect((await read()).connectionVersion).toBe(3);
  });

  it("ignores a re-auth request from an older connection and applies one from the current", async () => {
    await upsert({ refreshToken: "new", historyId: "1" });
    await needsReauth(1);
    expect((await read()).status).toBe("active");
    await needsReauth(2);
    expect((await read()).status).toBe("needs_reauth");
  });

  it("finds an active mailbox by its address, as ids only", async () => {
    const email = `finder-${orgId}@acme.example`;
    const connected = await withOrg(db, orgId, (tx) =>
      upsertMailbox(tx, { email, refreshToken: "refresh-secret", historyId: "1" }, key),
    );
    const ref = { orgId, mailboxId: connected.mailboxId };
    expect(await findMailboxByEmail(db, email)).toEqual(ref);
    expect(await findMailboxByEmail(db, email.toUpperCase())).toEqual(ref);
    expect(await findMailboxByEmail(db, `other-${email}`)).toBeNull();
    // Not a pattern.
    expect(await findMailboxByEmail(db, "%")).toBeNull();
    await withOrg(db, orgId, (tx) => markNeedsReauth(tx, ref.mailboxId, 1));
    expect(await findMailboxByEmail(db, email)).toBeNull();
  });

  it("audits every connect", async () => {
    await upsert({ refreshToken: "new", historyId: "1" });
    const rows = await withOrg(db, orgId, (tx) =>
      tx.select({ action: auditLog.action, subjectId: auditLog.subjectId }).from(auditLog),
    );
    expect(rows).toEqual([
      { action: "mailbox.connected", subjectId: mailboxId },
      { action: "mailbox.connected", subjectId: mailboxId },
    ]);
  });
});
