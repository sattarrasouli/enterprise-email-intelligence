import type { SanitizedEmail } from "@eei/core";
import { and, eq } from "drizzle-orm";
import type { OrgTx } from "./client.js";
import { removePending } from "./pending.js";
import { messages, pendingMessages, type ReviewReason } from "./schema.js";

// Lock order: everything that stores a message takes its pending row first and inserts second, so
// two transactions storing the same message wait for each other instead of deadlocking.

export async function messageExists(tx: OrgTx, mailboxId: string, providerMessageId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.mailboxId, mailboxId), eq(messages.providerMessageId, providerMessageId)));
  return rows.length > 0;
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

export type NeedsReview = { mailboxId: string; messageId: string; threadId?: string; reason: ReviewReason };

/** Records that a message could not be sanitized. Never takes any content. No longer pending afterwards. */
export async function insertNeedsReview(tx: OrgTx, input: NeedsReview): Promise<void> {
  await removePending(tx, input.mailboxId, input.messageId);
  await tx
    .insert(messages)
    .values({
      mailboxId: input.mailboxId,
      providerMessageId: input.messageId,
      providerThreadId: input.threadId ?? null,
      status: "needs_review",
      reviewReason: input.reason,
    })
    .onConflictDoNothing({ target: [messages.mailboxId, messages.providerMessageId] });
}

/**
 * `insertNeedsReview` for a message that is still unfinished; false, changing nothing, for one already
 * stored or skipped. Waits for a transaction that is finishing the message at the same time.
 */
export async function insertNeedsReviewIfPending(tx: OrgTx, input: NeedsReview): Promise<boolean> {
  const pending = await tx
    .select({ id: pendingMessages.providerMessageId })
    .from(pendingMessages)
    .where(
      and(eq(pendingMessages.mailboxId, input.mailboxId), eq(pendingMessages.providerMessageId, input.messageId)),
    )
    .for("update");
  if (pending.length === 0) return false;
  await insertNeedsReview(tx, input);
  return true;
}
