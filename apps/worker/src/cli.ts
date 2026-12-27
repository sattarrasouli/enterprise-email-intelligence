import { createGmailClient, GMAIL_MODIFY_SCOPE, GMAIL_SCOPE, type GmailClient, runOAuthFlow } from "@eei/connectors";
import {
  addUser,
  createOrg,
  type Db,
  getDataKey,
  listOrgIds,
  type MailboxOverview,
  type MailboxRef,
  mailboxStatus,
  migrateDb,
  type OrgTx,
  retryReviewed,
  retryUnanswered,
  rotateMasterKey,
  upsertMailbox,
  withOrg,
  writeAudit,
} from "@eei/db";
import { MasterKeySchema } from "@eei/core";
import { VaultError } from "@eei/pii";
import { z } from "zod";
import { loadWorkerConfig, type WorkerConfig } from "./config.js";
import { describeError, openDatabase, UserError } from "./startup.js";

const CONSENT_TIMEOUT_MS = 10 * 60_000;
const ORG_NAME = "default";

const EmailSchema = z.string().trim().toLowerCase().pipe(z.email());

export interface ConnectDeps {
  db: Db;
  masterKey: Buffer;
  /** Asks the mailbox owner for access. */
  authorize(): Promise<{ refreshToken: string }>;
  /** Whether `authorize` asks for more than reading. */
  canModify?: boolean;
  clientFor(refreshToken: string): GmailClient;
}

/** Connects a mailbox, or reconnects a known one. Stores nothing until Google has granted access. */
export async function connectMailbox(deps: ConnectDeps): Promise<MailboxRef> {
  const { db, masterKey } = deps;
  // Problems the user has to fix are better found before the consent than after it.
  const existing = await findOrg(db);
  if (existing) await checkMasterKey(db, existing, masterKey);

  const { refreshToken } = await deps.authorize();
  const profile = await deps.clientFor(refreshToken).getProfile();
  const email = EmailSchema.safeParse(profile.email);
  if (!email.success) throw new UserError("Gmail returned an address that cannot be used. Nothing was stored.");

  // Read again: the consent can take minutes.
  const orgId = (await findOrg(db)) ?? (await createOrg(db, ORG_NAME, masterKey)).orgId;
  const { mailboxId } = await withOrg(db, orgId, async (tx) =>
    upsertMailbox(
      tx,
      { email: email.data, refreshToken, historyId: profile.historyId, canModify: deps.canModify ?? false },
      await getDataKey(tx, masterKey),
    ),
  );
  return { orgId, mailboxId };
}

async function findOrg(db: Db): Promise<string | undefined> {
  const orgIds = await listOrgIds(db);
  if (orgIds.length > 1) throw new UserError("The database holds more than one org, which this command does not support.");
  return orgIds[0];
}

async function checkMasterKey(db: Db, orgId: string, masterKey: Buffer): Promise<void> {
  try {
    await withOrg(db, orgId, (tx) => getDataKey(tx, masterKey));
  } catch (error) {
    if (!(error instanceof VaultError)) throw error;
    throw new UserError("VAULT_MASTER_KEY is not the key this database was set up with.");
  }
}

/** Prints the consent page's address and waits for the user, until Ctrl-C or the time limit. */
export async function authorizeInBrowser(
  google: WorkerConfig["google"],
  print: (line: string) => void,
  canModify = false,
  timeoutMs = CONSENT_TIMEOUT_MS,
): Promise<{ refreshToken: string }> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, timeoutMs);
  process.on("SIGINT", abort);
  try {
    return await runOAuthFlow({
      ...google,
      scope: canModify ? GMAIL_MODIFY_SCOPE : GMAIL_SCOPE,
      signal: controller.signal,
      onUrl: (url) => print(`Open this page in a browser on this computer and allow access:\n\n${url}\n`),
    });
  } finally {
    clearTimeout(timer);
    process.off("SIGINT", abort);
  }
}

function formatStatus(mailbox: MailboxOverview): string[] {
  const row = (label: string, value: string | number) => `  ${label.padEnd(12)}  ${value}`;
  return [
    `mailbox ${mailbox.mailboxId}`,
    row("status", mailbox.status === "needs_reauth" ? "needs_reauth (run: pnpm mailbox:connect)" : mailbox.status),
    row("last sync", mailbox.lastSyncedAt?.toISOString() ?? "never"),
    ...mailbox.messages.map(({ status, reviewReason, count }) =>
      row(status, reviewReason ? `${count} (${reviewReason})` : count),
    ),
    row("pending", mailbox.pending),
    ...mailbox.analyzed.map(({ status, count }) => row("analyzed", status === "ok" ? count : `${count} (${status})`)),
  ];
}

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
}

type Command = (config: WorkerConfig, io: CliIo, arg: string | undefined, env: Env) => Promise<void>;
type Env = Record<string, string | undefined>;

/** The names of the optional arguments, by command. */
const ARGUMENTS: Record<string, string> = { "mailbox:retry": "mailbox ID", "user:add": "email address" };

const COMMANDS: Record<string, Command> = {
  async "db:migrate"(config, io) {
    await migrateDb(config.databaseUrl);
    io.out("The database is up to date.");
  },

  async "mailbox:connect"({ databaseUrl, vault, google, gmailActions }, io) {
    await withDatabase(databaseUrl, async (db) => {
      const { mailboxId } = await connectMailbox({
        db,
        masterKey: vault.masterKey,
        authorize: () => authorizeInBrowser(google, io.out, gmailActions),
        canModify: gmailActions,
        clientFor: (refreshToken) => createGmailClient({ ...google, refreshToken }),
      });
      io.out(`Connected mailbox ${mailboxId}.`);
    });
  },

  async "mailbox:status"({ databaseUrl }, io) {
    const mailboxes = await withDatabase(databaseUrl, mailboxStatus);
    if (mailboxes.length === 0) io.out("No mailbox is connected. Run: pnpm mailbox:connect");
    for (const mailbox of mailboxes) for (const line of formatStatus(mailbox)) io.out(line);
  },

  async "mailbox:retry"({ databaseUrl }, io, mailboxId) {
    const count = await withDatabase(databaseUrl, (db) => retryReview(db, mailboxId));
    io.out(`Messages to process again: ${count}`);
  },

  /** Run with the worker and the API stopped: they hold the old key. */
  async "vault:rotate"({ databaseUrl, vault }, io, _arg, env) {
    const newKey = MasterKeySchema.safeParse(env.NEW_VAULT_MASTER_KEY ?? "");
    if (!newKey.success) throw new UserError("NEW_VAULT_MASTER_KEY must be 32 random bytes in base64: openssl rand -base64 32");
    if (newKey.data.equals(vault.masterKey)) throw new UserError("NEW_VAULT_MASTER_KEY is the present key.");
    try {
      await withDatabase(databaseUrl, (db) => rotateMasterKey(db, vault.masterKey, newKey.data));
    } catch (error) {
      if (error instanceof VaultError) throw new UserError("VAULT_MASTER_KEY is not the key this database was set up with.");
      throw error;
    }
    io.out("The new key is in place. Set VAULT_MASTER_KEY to it before starting the worker and the API again.");
  },

  /** The first person for the dashboard. They invite the others there. */
  async "user:add"({ databaseUrl, vault }, io, address) {
    const email = EmailSchema.safeParse(address);
    if (!email.success) throw new UserError("Give the Google address of the person: pnpm user:add <email address>");
    await withDatabase(databaseUrl, (db) => addOwner(db, vault.masterKey, email.data));
    io.out("Added an owner. They can sign in to the dashboard with this Google address.");
  },
};

async function addOwner(db: Db, masterKey: Buffer, email: string): Promise<void> {
  const existing = await findOrg(db);
  if (existing) await checkMasterKey(db, existing, masterKey);
  const orgId = existing ?? (await createOrg(db, ORG_NAME, masterKey)).orgId;
  await withOrg(db, orgId, async (tx) => {
    const added = await addUser(tx, { email, role: "owner" });
    if (!added) throw new UserError("This address already belongs to somebody.");
    await writeAudit(tx, { action: "user.invited", subjectId: added.userId, actorId: null });
  });
}

/** Makes `needs_review` messages and insights of every org, or of one mailbox, open again; the next sync queues them. */
async function retryReview(db: Db, mailboxId?: string): Promise<number> {
  if (mailboxId !== undefined) {
    const mailbox = (await mailboxStatus(db)).find((box) => box.mailboxId === mailboxId.toLowerCase());
    if (!mailbox) throw new UserError("There is no mailbox with this ID. Run: pnpm mailbox:status");
    return withOrg(db, mailbox.orgId, (tx) => retryAll(tx, mailbox.mailboxId));
  }
  let count = 0;
  for (const orgId of await listOrgIds(db)) count += await withOrg(db, orgId, (tx) => retryAll(tx));
  return count;
}

async function retryAll(tx: OrgTx, mailboxId?: string): Promise<number> {
  return (await retryReviewed(tx, mailboxId)) + (await retryUnanswered(tx, mailboxId));
}

async function withDatabase<T>(url: string, fn: (db: Db) => Promise<T>): Promise<T> {
  const db = await openDatabase(url);
  try {
    return await fn(db);
  } finally {
    await db.close();
  }
}

/** Returns the exit code. Prints fixed texts, codes, IDs and counts only, plus the consent page's address. */
export async function runCli(argv: string[], env: Record<string, string | undefined>, io: CliIo): Promise<number> {
  const [name = "", ...rest] = argv;
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command || rest.length > (name in ARGUMENTS ? 1 : 0)) {
    const usage = Object.keys(COMMANDS).map((key) => (ARGUMENTS[key] ? `${key} [${ARGUMENTS[key]}]` : key));
    io.err(`usage: cli <${usage.join(" | ")}>`);
    return 2;
  }
  try {
    await command(loadWorkerConfig(env), io, rest[0], env);
    return 0;
  } catch (error) {
    io.err(`error: ${describeError(error)}`);
    return 1;
  }
}

/** For errors outside any command's control. Node would print the whole error, which may quote secrets. */
export const crashHandler = (io: CliIo, exit: (code: number) => void) => (): void => {
  io.err(`error: ${describeError(undefined)}`);
  exit(1);
};

if (import.meta.main) {
  const io: CliIo = { out: console.log, err: console.error };
  process.on("uncaughtException", crashHandler(io, process.exit));
  process.exitCode = await runCli(process.argv.slice(2), process.env, io);
}
