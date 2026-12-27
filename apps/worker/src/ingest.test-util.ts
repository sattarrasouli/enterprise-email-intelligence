import { randomBytes, randomUUID } from "node:crypto";
import { ConnectorError, type GmailClient, type GmailMessage } from "@eei/connectors";
import {
  addPending,
  createOrg,
  type Db,
  getDataKey,
  getMailbox,
  listPending,
  loadTokens,
  type MailboxRef,
  upsertMailbox,
  withOrg,
} from "@eei/db";
import { createTestDb } from "@eei/db/testing";
import { createPatternDetector, createSanitizer, type Detector, type Sanitizer } from "@eei/pii";
import pg from "pg";
import { vi } from "vitest";
import type { IngestDeps } from "./ingest.js";

// Every person, number and address here is invented.
export const PHONE = "+39 02 1234 5678";
export const IBAN = "IT60X0542811101000000123456";
export const OWNER = "owner@acme.example";
export const MARCO = { name: "Marco Rossi", email: "marco.rossi@example.com" };
export const BODY = `Hello, Marco Rossi here.\nCall ${PHONE} or pay to ${IBAN}.`;

export type MessageRow = {
  provider_message_id: string;
  provider_thread_id: string | null;
  status: string;
  review_reason: string | null;
  subject: string | null;
  text: string | null;
  content_hash: string | null;
};

export function gmailMessage(
  id: string,
  o: { threadId?: string; labels?: string[]; from?: { name: string; email: string }; body?: string; at?: Date } = {},
): GmailMessage {
  const from = o.from ?? MARCO;
  const mime = [
    `From: ${from.name} <${from.email}>`,
    `To: ${OWNER}`,
    `Subject: Invoice from ${from.name}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    o.body ?? BODY,
  ].join("\r\n");
  return {
    id,
    threadId: o.threadId ?? "aa01",
    labelIds: o.labels ?? ["INBOX"],
    internalDate: String(o.at?.getTime() ?? 1767323045000),
    raw: Buffer.from(mime).toString("base64url"),
  };
}

export const patterns = createPatternDetector({ defaultPhoneCountry: "IT" });

export const sanitizerWith = (...detectors: Detector[]): Sanitizer =>
  createSanitizer(detectors, {
    level: "standard",
    detectorTimeoutMs: 200,
    defaultPhoneCountry: "IT",
    orgDomains: ["acme.example"],
    allowlist: [],
  });

/** A private database with fake Gmail in front of it. Call `reset` before each test for a fresh mailbox. */
export async function createIngestFixture() {
  const test = await createTestDb();
  const db: Db = test.db;
  const admin = new pg.Pool({ connectionString: test.url });
  const masterKey = randomBytes(32);
  const inbox = new Map<string, GmailMessage>();
  const getMessage = vi.fn<GmailClient["getMessage"]>();
  const clientFor = vi.fn<(refreshToken: string) => GmailClient>();
  const ref: MailboxRef = { orgId: "", mailboxId: "" };
  const deps: IngestDeps = { db, masterKey, clientFor, sanitizer: sanitizerWith(patterns) };

  const connect = (refreshToken: string, canModify = false) =>
    withOrg(db, ref.orgId, async (tx) =>
      upsertMailbox(tx, { email: OWNER, refreshToken, historyId: "100", canModify }, await getDataKey(tx, masterKey)),
    );

  return {
    db,
    masterKey,
    inbox,
    getMessage,
    clientFor,
    ref,
    deps,
    connect,
    async reset() {
      vi.resetAllMocks();
      inbox.clear();
      getMessage.mockImplementation(async (id) => {
        const message = inbox.get(id);
        if (!message) throw new ConnectorError("not_found");
        return message;
      });
      clientFor.mockReturnValue({ getMessage } as Partial<GmailClient> as GmailClient);
      deps.db = db;
      deps.sanitizer = sanitizerWith(patterns);
      ref.orgId = (await createOrg(db, "Acme", masterKey)).orgId;
      ref.mailboxId = (await connect("first-token")).mailboxId;
    },
    /** Puts messages in the fake mailbox and on the list of unfinished work, as a sync would. */
    async receive(...messages: GmailMessage[]) {
      for (const message of messages) inbox.set(message.id, message);
      await withOrg(db, ref.orgId, (tx) =>
        addPending(
          tx,
          ref.mailboxId,
          messages.map((m) => m.id),
        ),
      );
    },
    /** `addPending` ignores stored messages; a sync racing an ingest job can still leave one pending. */
    async forcePending(messageId: string) {
      await admin.query("insert into pending_messages (org_id, mailbox_id, provider_message_id) values ($1, $2, $3)", [
        ref.orgId,
        ref.mailboxId,
        messageId,
      ]);
    },
    pending: () => withOrg(db, ref.orgId, (tx) => listPending(tx, ref.mailboxId)),
    mailbox: () =>
      withOrg(db, ref.orgId, async (tx) => getMailbox(tx, ref.mailboxId, await getDataKey(tx, masterKey))),
    tokens: (threadId: string) =>
      withOrg(db, ref.orgId, async (tx) => loadTokens(tx, ref.mailboxId, threadId, await getDataKey(tx, masterKey))),
    async rows(): Promise<MessageRow[]> {
      const { rows } = await admin.query<MessageRow>(
        "select * from messages where mailbox_id = $1 order by provider_message_id",
        [ref.mailboxId],
      );
      return rows;
    },
    async setMailboxSettings(settings: object) {
      await admin.query("update mailboxes set settings = $2 where id = $1", [ref.mailboxId, JSON.stringify(settings)]);
    },
    /** As if nothing had happened in any thread for this many days. */
    async ageVault(days: number) {
      await admin.query("update pii_vault set last_activity_at = now() - make_interval(days => $1)", [days]);
    },
    /** Rows of this mailbox, read past row security. `sql` must not have a where clause. */
    async query(sql: string): Promise<Record<string, unknown>[]> {
      return (await admin.query(`${sql} where mailbox_id = $1`, [ref.mailboxId])).rows;
    },
    /** Every row of every table exactly as stored, read past row security. */
    async dumpAllTables(): Promise<Record<string, unknown[]>> {
      const { rows: tables } = await admin.query<{ schemaname: string; tablename: string }>(
        "select schemaname, tablename from pg_tables where schemaname not in ('pg_catalog', 'information_schema')",
      );
      const dump: Record<string, unknown[]> = {};
      for (const { schemaname, tablename } of tables) {
        dump[tablename] = (await admin.query(`select * from "${schemaname}"."${tablename}"`)).rows;
      }
      return dump;
    },
    async drop() {
      await admin.end();
      await test.drop();
    },
  };
}
export type IngestFixture = Awaited<ReturnType<typeof createIngestFixture>>;

export const newPrefix = () => `test-${randomUUID()}`;
