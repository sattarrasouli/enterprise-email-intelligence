import { randomBytes, randomUUID } from "node:crypto";
import { ThreadTokens } from "@eei/pii";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listAudit } from "./audit.js";
import { type Db, withOrg, withUser } from "./client.js";
import { deleteMailbox, listMailboxes, listMessages, mailboxHealth } from "./dashboard.js";
import { upsertMailbox } from "./mailboxes.js";
import { insertNeedsReview } from "./messages.js";
import { createTestDb, skipDbTests } from "./testing.js";
import {
  addGrant, addUser, createSession, deleteSession, deleteUser, findSession, hasOtherOwner, listUsers, removeGrant, signInUser,
} from "./users.js";
import { createOrg, getDataKey, loadTokens, saveTokens } from "./vault.js";

const masterKey = randomBytes(32);

describe.skipIf(skipDbTests)("who sees what", () => {
  let test: Awaited<ReturnType<typeof createTestDb>>;
  let db: Db;
  let orgId: string;
  let key: Buffer;
  let n = 0;
  let ada: string;
  let bruno: string;
  let adasBox: string;

  const as = <T>(userId: string, fn: Parameters<typeof withUser<T>>[2]) => withUser(db, { orgId, userId }, fn);
  const org = <T>(fn: Parameters<typeof withOrg<T>>[2]) => withOrg(db, orgId, fn);
  const invite = async (name: string, role: "owner" | "member" = "member") =>
    (await org((tx) => addUser(tx, { email: `${name}${n}@acme.example`, role })))!.userId;
  const connect = async (name: string, ownerId?: string) => {
    const input = { email: `${name}${n}@acme.example`, refreshToken: "r", historyId: "1", ...(ownerId && { ownerId }) };
    const { mailboxId } = await org((tx) => upsertMailbox(tx, input, key));
    await org(async (tx) => {
      await insertNeedsReview(tx, { mailboxId, messageId: "m1", reason: "internal" });
      const tokens = new ThreadTokens();
      tokens.tokenFor("PERSON", "Marco");
      await saveTokens(tx, mailboxId, "t1", tokens, key);
    });
    return mailboxId;
  };

  beforeAll(async () => {
    test = await createTestDb();
    db = test.db;
  });
  afterAll(() => test?.drop());
  beforeEach(async () => {
    n++;
    orgId = (await createOrg(db, "Acme", masterKey)).orgId;
    key = await org((tx) => getDataKey(tx, masterKey));
    ada = await invite("ada", "owner");
    bruno = await invite("bruno");
    adasBox = await connect("ada", ada);
  });

  const seen = async (userId: string) => ({
    boxes: (await as(userId, listMailboxes)).length,
    mail: (await as(userId, (tx) => listMessages(tx, { limit: 10 }))).length,
    tokens: (await as(userId, (tx) => loadTokens(tx, adasBox, "t1", key))).entries().length,
  });

  it("shows a mailbox to its owner and to people it is shared with, whatever their role", async () => {
    await connect("bruno", bruno);
    expect(await seen(ada)).toEqual({ boxes: 1, mail: 1, tokens: 1 });
    // One of their own, and nothing of Ada's.
    expect(await seen(bruno)).toEqual({ boxes: 1, mail: 1, tokens: 0 });
    await org((tx) => addGrant(tx, adasBox, `BRUNO${n}@acme.example`));
    expect(await seen(bruno)).toEqual({ boxes: 2, mail: 2, tokens: 1 });
    await org((tx) => removeGrant(tx, adasBox, bruno));
    expect(await seen(bruno)).toEqual({ boxes: 1, mail: 1, tokens: 0 });
    expect(await seen(randomUUID())).toEqual({ boxes: 0, mail: 0, tokens: 0 });
  });

  it("does not let a person write into a mailbox they cannot see", async () => {
    await expect(
      as(bruno, (tx) => insertNeedsReview(tx, { mailboxId: adasBox, messageId: "m2", reason: "internal" })),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("ties an invitation to the first Google account and hands over the mailbox", async () => {
    const box = await connect("bruno");
    const email = `Bruno${n}@acme.example`;
    expect(await signInUser(db, { sub: `s${n}`, email })).toMatchObject({ userId: bruno, orgId, role: "member" });
    expect((await as(bruno, listMailboxes)).map((m) => m.mailboxId)).toEqual([box]);
    expect(await signInUser(db, { sub: "somebody-else", email })).toBeNull();
    expect(await signInUser(db, { sub: `s${n}`, email: "renamed@acme.example" })).toMatchObject({ userId: bruno });
    expect(await signInUser(db, { sub: "x", email: "stranger@b.example" })).toBeNull();
  });

  it("ends sessions by time, by signing out and with the person", async () => {
    const session = (tokenHash: string, ms: number) =>
      createSession(db, { orgId, userId: bruno, tokenHash, expiresAt: new Date(Date.now() + ms) });
    await session(`old${n}`, -1000);
    await session(`a${n}`, 60_000);
    await session(`b${n}`, 60_000);
    expect(await findSession(db, `old${n}`)).toBeNull();
    expect(await findSession(db, `a${n}`)).toMatchObject({ userId: bruno });
    await deleteSession(db, `a${n}`);
    expect(await findSession(db, `a${n}`)).toBeNull();
    await org((tx) => deleteUser(tx, bruno));
    expect(await findSession(db, `b${n}`)).toBeNull();
  });

  it("knows the last owner, and takes an address only once", async () => {
    expect(await org((tx) => hasOtherOwner(tx, ada))).toBe(false);
    expect(await org((tx) => hasOtherOwner(tx, bruno))).toBe(true);
    const other = (await createOrg(db, "Other", masterKey)).orgId;
    expect(await withOrg(db, other, (tx) => addUser(tx, { email: `ada${n}@acme.example`, role: "owner" }))).toBeNull();
    expect((await org(listUsers)).map((u) => [u.role, u.mailboxes])).toEqual([["owner", 1], ["member", 0]]);
  });

  it("deletes everything about a mailbox and keeps the audit log", async () => {
    expect(await org(mailboxHealth)).toMatchObject([{ messages: 1, needsReview: 1, ownerEmail: `ada${n}@acme.example` }]);
    await org((tx) => deleteMailbox(tx, adasBox));
    expect(await seen(ada)).toEqual({ boxes: 0, mail: 0, tokens: 0 });
    expect(await org((tx) => listAudit(tx, { limit: 10, offset: 0 }))).toMatchObject([
      { action: "mailbox.connected", subjectId: adasBox, actorId: ada, actorEmail: `ada${n}@acme.example` },
    ]);
  });
});
