import type { Priority, SanitizedEmail, SortOutput } from "@eei/core";
import { and, eq, sql } from "drizzle-orm";
import type { OrgTx } from "./client.js";
import { removePending } from "./pending.js";
import { insights, messages, pendingMessages, type ReviewReason } from "./schema.js";

// Lock order: everything that stores a message or takes it back takes its pending row first and the
// message row second, so two transactions on the same message wait for each other instead of deadlocking.

export async function messageExists(tx: OrgTx, mailboxId: string, providerMessageId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.mailboxId, mailboxId), eq(messages.providerMessageId, providerMessageId)));
  return rows.length > 0;
}

/**
 * Whether the message is stored; if so, it is no longer pending afterwards. Only an id that was locked before
 * looking is removed: `retryReviewed` may add it, and delete the message, right after the look.
 */
export async function finishIfStored(tx: OrgTx, mailboxId: string, messageId: string): Promise<boolean> {
  const wasPending = await lockPending(tx, mailboxId, messageId);
  const stored = await messageExists(tx, mailboxId, messageId);
  if (stored && wasPending) await removePending(tx, mailboxId, messageId);
  return stored;
}

/** Waits for a transaction that is working on the same id. False if the message is not pending. */
async function lockPending(tx: OrgTx, mailboxId: string, messageId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: pendingMessages.providerMessageId })
    .from(pendingMessages)
    .where(and(eq(pendingMessages.mailboxId, mailboxId), eq(pendingMessages.providerMessageId, messageId)))
    .for("update");
  return rows.length > 0;
}

/**
 * Makes the org's `needs_review` messages, or those of one mailbox, pending again and deletes their rows.
 * Returns how many. A job still running for one of them can store it meanwhile; it is never lost.
 */
export async function retryReviewed(tx: OrgTx, mailboxId?: string): Promise<number> {
  const found = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(eq(messages.status, "needs_review"), mailboxId === undefined ? undefined : eq(messages.mailboxId, mailboxId)),
    );
  // One array parameter: a parameter per id would exceed Postgres's limit of 65,535.
  const isFound = sql`${messages.id} = any(${sql.param(found.map((row) => row.id))}::uuid[])`;
  // Updating an id that is pending already locks it, so that no job can remove it before this commits.
  await tx.execute(sql`
    insert into ${pendingMessages} (mailbox_id, provider_message_id)
    select ${messages.mailboxId}, ${messages.providerMessageId} from ${messages}
    where ${isFound}
    order by ${messages.mailboxId}, ${messages.providerMessageId}
    on conflict (mailbox_id, provider_message_id) do update set created_at = excluded.created_at
  `);
  const deleted = await tx.delete(messages).where(isFound).returning({ id: messages.id });
  return deleted.length;
}

/** Keeps an already stored message as it is, whatever its status. Either way it is no longer pending. */
export async function insertSanitized(tx: OrgTx, email: SanitizedEmail, contentHash: string): Promise<void> {
  await removePending(tx, email.mailboxId, email.messageId);
  await tx
    .insert(messages)
    .values({
      mailboxId: email.mailboxId,
      providerMessageId: email.messageId,
      providerThreadId: email.threadId,
      status: "sanitized",
      from: email.from,
      to: email.to,
      cc: email.cc,
      subject: email.subject,
      text: email.text,
      labels: email.labels,
      receivedAt: new Date(email.receivedAt),
      contentHash,
    })
    .onConflictDoNothing({ target: [messages.mailboxId, messages.providerMessageId] });
}

export type NeedsReview = { mailboxId: string; messageId: string; threadId?: string; reason: ReviewReason;
  /** How a local model sorted it. */
  sorted?: { model: string; output: SortOutput };
};

/** Records that a message could not be sanitized. Never takes any content. No longer pending afterwards. */
export async function insertNeedsReview(tx: OrgTx, input: NeedsReview): Promise<void> {
  await removePending(tx, input.mailboxId, input.messageId);
  const [row] = await tx
    .insert(messages)
    .values({
      mailboxId: input.mailboxId,
      providerMessageId: input.messageId,
      providerThreadId: input.threadId ?? null,
      status: "needs_review",
      reviewReason: input.reason,
    })
    .onConflictDoNothing({ target: [messages.mailboxId, messages.providerMessageId] })
    .returning({ id: messages.id });
  if (!row || !input.sorted) return;
  const { category, priority, needsReply, confidence } = input.sorted.output;
  await tx.insert(insights).values({
    messageId: row.id, mailboxId: input.mailboxId, status: "sorted", model: input.sorted.model,
    category, priority: priority as Priority, needsReply, confidence,
  });
}

/**
 * `insertNeedsReview` for a message that is still unfinished; false, changing nothing, for one already
 * stored or skipped. Waits for a transaction that is finishing the message at the same time.
 */
export async function insertNeedsReviewIfPending(tx: OrgTx, input: NeedsReview): Promise<boolean> {
  if (!(await lockPending(tx, input.mailboxId, input.messageId))) return false;
  await insertNeedsReview(tx, input);
  return true;
}
