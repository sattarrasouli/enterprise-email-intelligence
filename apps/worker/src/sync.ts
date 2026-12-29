import { ConnectorError, type ConnectorErrorCode, type GmailClient } from "@eei/connectors";
import {
  addPending,
  advanceCursor,
  type Db,
  getDataKey,
  getMailbox,
  listPending,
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
  /** Jobs handed to the queue, including those for messages found by earlier runs. */
  queued: number;
}

type NewMail = { mode: SyncResult["mode"]; messageIds: string[]; historyId: string };

/**
 * Records messages that are new since the last sync as pending, then queues an ingest job for
 * every pending message of the mailbox. Ids stay pending until ingest stores the message, so
 * whatever a failed queue, a failed job or a revoked token leaves behind is queued by a later run.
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
    found = await findNewMail(deps.clientFor(mailbox.refreshToken), mailbox, deps.backfillDays);
  } catch (error) {
    if (!hasCode(error, "auth_revoked")) throw error;
    await withOrg(db, ref.orgId, (tx) => markNeedsReauth(tx, ref.mailboxId, mailbox.connectionVersion));
    return { mode: "skipped", queued: 0 };
  }

  const { mode, messageIds, historyId } = found;
  // One transaction: the cursor must never pass a message that is not recorded.
  const pending = await withOrg(db, ref.orgId, async (tx) => {
    await addPending(tx, ref.mailboxId, messageIds);
    await advanceCursor(tx, ref.mailboxId, historyId, startedAt);
    if (!mailbox.backfilledAt) await markBackfilled(tx, ref.mailboxId);
    return listPending(tx, ref.mailboxId);
  });

  for (let i = 0; i < pending.length; i += ENQUEUE_CHUNK) {
    const chunk = pending.slice(i, i + ENQUEUE_CHUNK);
    await deps.enqueue(chunk.map((messageId) => ({ orgId: ref.orgId, mailboxId: ref.mailboxId, messageId })));
  }
  return { mode, queued: pending.length };
}

async function findNewMail(client: GmailClient, mailbox: Mailbox, backfillDays: number): Promise<NewMail> {
  // Counted from connecting, not from now: the first sync may come much later.
  const earliest = mailbox.createdAt.getTime() - backfillDays * DAY_MS;

  if (!mailbox.backfilledAt && backfillDays > 0) {
    return { mode: "backfill", ...(await listSince(client, earliest)) };
  }

  try {
    const { addedIds, historyId } = await client.listHistory(mailbox.historyId);
    return { mode: "history", messageIds: addedIds, historyId };
  } catch (error) {
    if (!hasCode(error, "history_expired")) throw error;
  }
  // Mail before the last sync is already recorded; the extra day covers mail that Gmail listed late.
  const lastSynced = mailbox.lastSyncedAt?.getTime() ?? 0;
  return { mode: "recovery", ...(await listSince(client, Math.max(earliest, lastSynced - DAY_MS))) };
}

async function listSince(client: GmailClient, fromMs: number): Promise<{ messageIds: string[]; historyId: string }> {
  // Read before listing: mail arriving meanwhile is then found again through history, not missed.
  const { historyId } = await client.getProfile();
  const messageIds: string[] = [];
  // Ingest skips promotions anyway; leaving them out here saves fetching each one.
  const query = `after:${Math.floor(fromMs / 1000)} -category:promotions`;
  for await (const id of client.listMessageIds(query)) messageIds.push(id);
  return { messageIds, historyId };
}

function hasCode(error: unknown, code: ConnectorErrorCode): boolean {
  return error instanceof ConnectorError && error.code === code;
}
