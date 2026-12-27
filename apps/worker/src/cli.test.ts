import { randomBytes, randomUUID } from "node:crypto";
import { ConnectorError, OAuthError } from "@eei/connectors";
import {
  addPending,
  createOrg,
  getDataKey,
  insertNeedsReview,
  markNeedsReauth,
  upsertMailbox,
  withOrg,
} from "@eei/db";
import { skipDbTests } from "@eei/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { authorizeInBrowser, connectMailbox, type ConnectDeps, crashHandler, runCli } from "./cli.js";
import { createWorkerDb, FakeAccount, type WorkerDb } from "./main.test-util.js";

const google = { clientId: "invented-id", clientSecret: "invented-secret" };

function capture() {
  const lines: string[] = [];
  const print = (line: string) => void lines.push(line);
  return { lines, io: { out: print, err: print } };
}

describe("runCli", () => {
  it("names invalid settings but not their values", async () => {
    const { lines, io } = capture();
    expect(await runCli(["mailbox:status"], { DATABASE_URL: "not-a-url-secret" }, io)).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^error: Invalid configuration: .*DATABASE_URL/);
    expect(lines[0]).not.toContain("secret");
  });

  it("rejects an unknown command", async () => {
    const { lines, io } = capture();
    expect(await runCli(["nope"], {}, io)).toBe(2);
    expect(await runCli(["mailbox:status", "extra"], {}, io)).toBe(2);
    expect(await runCli(["mailbox:retry", "one", "two"], {}, io)).toBe(2);
    expect(new Set(lines).size).toBe(1);
    expect(lines.slice(0, 1)).toEqual(["usage: cli <db:migrate | mailbox:connect | mailbox:status | mailbox:retry [mailbox ID] | vault:rotate | user:add [email address]>"]);
  });
});

describe("crashHandler", () => {
  it("prints a fixed text instead of the error and exits with a failure", () => {
    const { lines, io } = capture();
    const exit = vi.fn<(code: number) => void>();
    const handle: (error: Error) => void = crashHandler(io, exit);
    handle(new Error("postgres://owner:hidden@db.example/x"));
    expect(lines).toEqual(["error: Unexpected failure (internal)."]);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });
});

describe("authorizeInBrowser", () => {
  it("gives up when the consent takes too long", async () => {
    const { lines, io } = capture();
    await expect(authorizeInBrowser(google, io.out, false, 50)).rejects.toMatchObject({ code: "aborted" });
    expect(lines.join("\n")).toContain("https://accounts.google.com/");
    expect(lines.join("\n")).not.toContain(google.clientSecret);
  });

  it("stops on Ctrl-C and removes its handler", async () => {
    const before = process.listeners("SIGINT");
    const pending = authorizeInBrowser(google, () => {});
    const outcome = expect(pending).rejects.toMatchObject({ code: "aborted" });
    const [handler] = process.listeners("SIGINT").filter((l) => !before.includes(l));
    handler!("SIGINT");
    await outcome;
    expect(process.listeners("SIGINT")).toEqual(before);
  });
});

describe.skipIf(skipDbTests)("mailbox commands", () => {
  const masterKey = randomBytes(32);
  let database: WorkerDb;
  let account: FakeAccount;
  let deps: ConnectDeps;
  let env: Record<string, string>;

  beforeAll(async () => {
    database = await createWorkerDb();
    env = {
      LLM_SANITIZE: "ollama:llama3.2:3b",
      VAULT_MASTER_KEY: masterKey.toString("base64"),
      DATABASE_URL: database.url,
      REDIS_URL: "redis://127.0.0.1:1",
      GOOGLE_CLIENT_ID: google.clientId,
      GOOGLE_CLIENT_SECRET: google.clientSecret,
    };
  });
  afterAll(() => database?.drop());
  beforeEach(async () => {
    await database.clear();
    account = new FakeAccount("Owner@Acme.example", "token-1");
    deps = {
      db: database.db,
      masterKey,
      authorize: async () => ({ refreshToken: account.token }),
      clientFor: (token) => account.client(token),
    };
  });

  it("connect twice keeps one org and one mailbox", async () => {
    const first = await connectMailbox(deps);
    account = new FakeAccount("owner@acme.example", "token-2");
    expect(await connectMailbox(deps)).toEqual(first);
    expect(await database.count("orgs")).toBe(1);
    const { rows } = await database.admin.query("select email, connection_version, history_id from mailboxes");
    expect(rows).toEqual([{ email: "owner@acme.example", connection_version: 2, history_id: "100" }]);
  });

  it.each([
    ["the consent is abandoned", () => (deps.authorize = () => Promise.reject(new OAuthError("aborted")))],
    [
      "the profile cannot be read",
      () => (account.syncError = new ConnectorError("fetch_failed")),
    ],
    ["the address is not valid", () => (account = new FakeAccount("not an address", "token-1"))],
  ])("stores nothing when %s", async (_case, arrange) => {
    arrange();
    const error = await connectMailbox(deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain("not an address");
    expect(await database.count("orgs")).toBe(0);
    expect(await database.count("mailboxes")).toBe(0);
  });

  it("refuses to choose between several orgs, before asking for consent", async () => {
    await createOrg(database.db, "A", masterKey);
    await createOrg(database.db, "B", masterKey);
    deps.authorize = vi.fn(deps.authorize);
    await expect(connectMailbox(deps)).rejects.toThrow("more than one org");
    expect(deps.authorize).not.toHaveBeenCalled();
  });

  it("refuses a master key that does not fit the org, before asking for consent", async () => {
    await createOrg(database.db, "A", masterKey);
    deps.authorize = vi.fn(deps.authorize);
    await expect(connectMailbox({ ...deps, masterKey: randomBytes(32) })).rejects.toThrow("VAULT_MASTER_KEY");
    expect(deps.authorize).not.toHaveBeenCalled();
  });

  it("status prints counts and no email address", async () => {
    const ref = await connectMailbox(deps);
    await withOrg(database.db, ref.orgId, async (tx) => {
      await insertNeedsReview(tx, { mailboxId: ref.mailboxId, messageId: "a1", reason: "tripwire" });
      await insertNeedsReview(tx, { mailboxId: ref.mailboxId, messageId: "a2", reason: "tripwire" });
      await insertNeedsReview(tx, { mailboxId: ref.mailboxId, messageId: "a3", reason: "internal" });
      await addPending(tx, ref.mailboxId, ["a4"]);
      await markNeedsReauth(tx, ref.mailboxId, 1);
    });
    const { lines, io } = capture();
    expect(await runCli(["mailbox:status"], env, io)).toBe(0);
    expect(lines).toEqual([
      `mailbox ${ref.mailboxId}`,
      "  status        needs_reauth (run: pnpm mailbox:connect)",
      "  last sync     never",
      "  needs_review  1 (internal)",
      "  needs_review  2 (tripwire)",
      "  pending       1",
    ]);
  });

  it("retry moves review messages of every org back to pending and prints their number", async () => {
    const first = await connectMailbox(deps);
    const { orgId } = await createOrg(database.db, "Other", masterKey);
    const { mailboxId } = await withOrg(database.db, orgId, async (tx) =>
      upsertMailbox(tx, { email: "b@b.example", refreshToken: "r", historyId: "1" }, await getDataKey(tx, masterKey)),
    );
    const second = { orgId, mailboxId };
    for (const ref of [first, second]) {
      await withOrg(database.db, ref.orgId, async (tx) => {
        await insertNeedsReview(tx, { mailboxId: ref.mailboxId, messageId: "a1", reason: "detector_timeout" });
      });
    }
    const { lines, io } = capture();
    expect(await runCli(["mailbox:retry", second.mailboxId], env, io)).toBe(0);
    expect([await database.pending(first), await database.pending(second)]).toEqual([[], ["a1"]]);
    await withOrg(database.db, second.orgId, (tx) =>
      insertNeedsReview(tx, { mailboxId: second.mailboxId, messageId: "a1", reason: "internal" }),
    );
    expect(await runCli(["mailbox:retry"], env, io)).toBe(0);
    expect([await database.pending(first), await database.pending(second)]).toEqual([["a1"], ["a1"]]);
    expect(lines).toEqual(["Messages to process again: 1", "Messages to process again: 2"]);
  });

  it.each(["owner@acme.example", randomUUID()])("retry refuses the mailbox ID %s without repeating it", async (id) => {
    const ref = await connectMailbox(deps);
    await withOrg(database.db, ref.orgId, (tx) =>
      insertNeedsReview(tx, { mailboxId: ref.mailboxId, messageId: "a1", reason: "internal" }),
    );
    const { lines, io } = capture();
    expect(await runCli(["mailbox:retry", id], env, io)).toBe(1);
    expect(lines).toEqual(["error: There is no mailbox with this ID. Run: pnpm mailbox:status"]);
    expect(await database.pending(ref)).toEqual([]);
  });

  it("status says when no mailbox is connected", async () => {
    const { lines, io } = capture();
    expect(await runCli(["mailbox:status"], env, io)).toBe(0);
    expect(lines).toEqual(["No mailbox is connected. Run: pnpm mailbox:connect"]);
  });

  it("migrates a database, also a second time", async () => {
    const { lines, io } = capture();
    expect(await runCli(["db:migrate"], env, io)).toBe(0);
    expect(lines).toEqual(["The database is up to date."]);
  });

  it("prints a code when the database cannot be reached", async () => {
    const { lines, io } = capture();
    const unreachable = { ...env, DATABASE_URL: "postgres://owner:hidden@127.0.0.1:1/x" };
    expect(await runCli(["mailbox:status"], unreachable, io)).toBe(1);
    expect(lines).toEqual(["error: The database failed (ECONNREFUSED)."]);
  });
});
