import { ConnectorError, type ConnectorErrorCode, type GmailClient } from "@eei/connectors";
import {
  advanceCursor,
  type Db,
  getDataKey,
  getMailbox,
  type Mailbox,
  type MailboxRef,
  markBackfilled,
  markNeedsReauth,
  withOrg,
} from "@eei/db";
import type { EnqueueIngest } from "./queues.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const ENQUEUE_CHUNK = 500;

export interface SyncDeps {
  db: Db;
  masterKey: Buffer;
  clientFor(refreshToken: string): GmailClient;
  enqueue: EnqueueIngest;
  backfillDays: number;
  now(): Date;
}

export interface SyncResult {
  mode: "history" | "backfill" | "recovery" | "skipped";
  queued: number;
}

type NewMail = { mode: SyncResult["mode"]; messageIds: string[]; historyId: string };

/**
 * Queues one ingest job per message that is new since the last sync. The cursor moves only
 * after every job is queued, so a failed run is repeated in full by the next one.
 */
export async function syncMailbox(deps: SyncDeps, ref: MailboxRef): Promise<SyncResult> {
  const { db, masterKey } = deps;
  // Mail arriving while this run works must count as after it.
  const startedAt = deps.now();

  const mailbox = await withOrg(db, ref.orgId, async (tx) =>
    getMailbox(tx, ref.mailboxId, await getDataKey(tx, masterKey)),
  );
  if (mailbox?.status !== "active") return { mode: "skipped", queued: 0 };

  let found: NewMail;
  try {
    found = await findNewMail(deps.clientFor(mailbox.refreshToken), mailbox, deps.backfillDays, startedAt);
  } catch (error) {
    if (!hasCode(error, "auth_revoked")) throw error;
    await withOrg(db, ref.orgId, (tx) => markNeedsReauth(tx, ref.mailboxId));
    return { mode: "skipped", queued: 0 };
  }

  const { mode, messageIds, historyId } = found;
  for (let i = 0; i < messageIds.length; i += ENQUEUE_CHUNK) {
    const chunk = messageIds.slice(i, i + ENQUEUE_CHUNK);
    await deps.enqueue(chunk.map((messageId) => ({ orgId: ref.orgId, mailboxId: ref.mailboxId, messageId })));
  }

  await withOrg(db, ref.orgId, async (tx) => {
    await advanceCursor(tx, ref.mailboxId, historyId, startedAt);
    if (mode !== "history" || !mailbox.backfilledAt) await markBackfilled(tx, ref.mailboxId);
  });
  return { mode, queued: messageIds.length };
}

async function findNewMail(
  client: GmailClient,
  mailbox: Mailbox,
  backfillDays: number,
  startedAt: Date,
): Promise<NewMail> {
  const listFrom = listStart(mailbox, backfillDays, startedAt);

  const nothingToBackfill = mailbox.lastSyncedAt === null && backfillDays === 0;
  if (!mailbox.backfilledAt && !nothingToBackfill) {
    return { mode: "backfill", ...(await listSince(client, listFrom)) };
  }

  try {
    const { addedIds, historyId } = await client.listHistory(mailbox.historyId);
    return { mode: "history", messageIds: addedIds, historyId };
  } catch (error) {
    if (!hasCode(error, "history_expired")) throw error;
  }
  return { mode: "recovery", ...(await listSince(client, listFrom)) };
}

/** Where to list from when history cannot be used, in milliseconds since the epoch. */
function listStart({ createdAt, lastSyncedAt }: Mailbox, backfillDays: number, startedAt: Date): number {
  const connected = createdAt.getTime();
  const windowStart = startedAt.getTime() - backfillDays * DAY_MS;
  if (!lastSyncedAt) {
    // Reached with 0 days only when history expired before the first sync: mail since connecting is still owed.
    return backfillDays === 0 ? connected : windowStart;
  }
  // A day of overlap covers mail that Gmail listed late; ingest ignores repeats.
  const start = Math.min(lastSyncedAt.getTime() - DAY_MS, windowStart);
  return Math.max(start, connected - backfillDays * DAY_MS);
}

async function listSince(client: GmailClient, fromMs: number): Promise<{ messageIds: string[]; historyId: string }> {
  // Read before listing: mail arriving meanwhile is then found again through history, not missed.
  const { historyId } = await client.getProfile();
  const messageIds: string[] = [];
  for await (const id of client.listMessageIds(`after:${Math.floor(fromMs / 1000)}`)) messageIds.push(id);
  return { messageIds, historyId };
}

function hasCode(error: unknown, code: ConnectorErrorCode): boolean {
  return error instanceof ConnectorError && error.code === code;
}
