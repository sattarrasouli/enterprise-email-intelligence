import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { ConnectorError, type GmailClient, type GmailMessage, type PullSubscription } from "@eei/connectors";
import { createDb, listPending, type MailboxRef, withOrg } from "@eei/db";
import { createTestDb } from "@eei/db/testing";
import pg from "pg";
import { vi } from "vitest";
import type { WorkerConfig } from "./config.js";
import type { MessageRow } from "./ingest.test-util.js";

const FIRST_HISTORY_ID = 100;

/** A Gmail account in memory, reachable only with its current refresh token. */
export class FakeAccount {
  readonly email: string;
  token: string;
  readonly #inbox: GmailMessage[] = [];
  /** Every message ID asked for, in order. */
  readonly fetched: string[] = [];
  /** Runs before each fetch; may throw or wait. */
  beforeFetch: (id: string) => void | Promise<void> = () => {};
  /** Set to make every sync of this account fail. */
  syncError: Error | undefined;
  /** The topic of every watch asked for, in order. */
  readonly watched: string[] = [];
  /** Set to make every watch of this account fail. */
  watchError: Error | undefined;
  /** Runs after each read of the history, before the answer arrives; may wait. */
  afterHistory: () => void | Promise<void> = () => {};

  readonly labels = new Map<string, string[]>();
  readonly drafts: { threadId: string; raw: string }[] = [];
  readonly inserted: string[] = [];

  constructor(email: string, token: string) {
    this.email = email;
    this.token = token;
  }

  receive(...messages: GmailMessage[]): void {
    this.#inbox.push(...messages);
  }

  client(token: string): GmailClient {
    const historyId = () => String(FIRST_HISTORY_ID + this.#inbox.length);
    const check = () => {
      if (token !== this.token) throw new ConnectorError("auth_revoked");
    };
    const checkSync = () => {
      check();
      if (this.syncError) throw this.syncError;
    };
    const inbox = this.#inbox;
    return {
      getProfile: async () => {
        checkSync();
        return { email: this.email, historyId: historyId() };
      },
      async *listMessageIds() {
        checkSync();
        yield* inbox.map((message) => message.id);
      },
      listHistory: async (start) => {
        checkSync();
        const seen = Number(start) - FIRST_HISTORY_ID;
        const answer = { addedIds: inbox.slice(seen).map((message) => message.id), historyId: historyId() };
        await this.afterHistory();
        return answer;
      },
      getMessage: async (id) => {
        check();
        this.fetched.push(id);
        await this.beforeFetch(id);
        check();
        const message = inbox.find((m) => m.id === id);
        if (!message) throw new ConnectorError("not_found");
        return message;
      },
      ensureLabels: async (names) => {
        check();
        return [...names];
      },
      addLabels: async (id, labels) => {
        check();
        this.labels.set(id, [...labels]);
      },
      getReplyHeaders: async (id) => {
        check();
        return { from: "Marco <marco.rossi@example.com>", subject: "Invoice", messageId: `<${id}@x>`, isAutomatic: false };
      },
      createDraft: async (threadId, raw) => {
        check();
        this.drafts.push({ threadId, raw });
        return { draftId: `d${this.drafts.length}` };
      },
      insertMessage: async (raw) => {
        check();
        this.inserted.push(raw);
        return { messageId: `digest${this.inserted.length}` };
      },
      watch: async (topic) => {
        check();
        this.watched.push(topic);
        if (this.watchError) throw this.watchError;
        return { expiresAt: new Date(Date.now() + 7 * 24 * 3_600_000) };
      },
    };
  }
}

/** A Pub/Sub subscription in memory. */
export class FakeSubscription extends EventEmitter implements PullSubscription {
  readonly close = vi.fn(async () => {});

  deliver(data: string) {
    const message = { data: Buffer.from(data), ack: vi.fn<() => void>(), nack: vi.fn<() => void>() };
    this.emit("message", message);
    return message;
  }

  /** What Gmail publishes when something changed in a mailbox. */
  notify(emailAddress: string) {
    return this.deliver(JSON.stringify({ emailAddress, historyId: 12345 }));
  }
}

export function workerConfig(o: { databaseUrl: string; redisUrl: string; masterKey?: Buffer }): WorkerConfig {
  return {
    llm: { sanitize: "ollama:llama3.2:3b", choices: [], prices: {}, timeoutMs: 5000 },
    ollama: { baseURL: "http://localhost:11434" },
    compat: [],
    vault: { masterKey: o.masterKey ?? randomBytes(32) },
    pii: {
      level: "standard",
      detectorTimeoutMs: 1000,
      defaultPhoneCountry: "IT",
      orgDomains: ["acme.example"],
      allowlist: [],
    },
    databaseUrl: o.databaseUrl,
    redisUrl: o.redisUrl,
    google: { clientId: "invented-id", clientSecret: "invented-secret" },
    backfillDays: 7,
    syncIntervalMs: 200,
    ingestConcurrency: 1,
    gmailActions: false,
  };
}

export async function createWorkerDb() {
  const test = await createTestDb();
  const admin = new pg.Pool({ connectionString: test.url });
  return {
    db: test.db,
    url: test.url,
    admin,
    /** Stands in for a second process with its own connections. */
    open: () => createDb(test.url),
    clear: () => admin.query("truncate orgs cascade"),
    pending: (ref: MailboxRef) => withOrg(test.db, ref.orgId, (tx) => listPending(tx, ref.mailboxId)),
    async rows(ref: MailboxRef): Promise<MessageRow[]> {
      const { rows } = await admin.query<MessageRow>(
        "select * from messages where mailbox_id = $1 order by provider_message_id",
        [ref.mailboxId],
      );
      return rows;
    },
    async count(table: "orgs" | "mailboxes"): Promise<number> {
      const { rows } = await admin.query<{ n: number }>(`select count(*)::int as n from ${table}`);
      return rows[0]!.n;
    },
    async drop() {
      await admin.end();
      await test.drop();
    },
  };
}
export type WorkerDb = Awaited<ReturnType<typeof createWorkerDb>>;
