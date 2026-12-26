import type { SanitizedEmail } from "@eei/core";
import { and, eq } from "drizzle-orm";
import type { OrgTx } from "./client.js";
import { messages, type ReviewReason } from "./schema.js";

export async function messageExists(tx: OrgTx, mailboxId: string, providerMessageId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.mailboxId, mailboxId), eq(messages.providerMessageId, providerMessageId)));
  return rows.length > 0;
}

/** Does nothing when the message is already stored, whatever its status. */
export async function insertSanitized(tx: OrgTx, email: SanitizedEmail, contentHash: string): Promise<void> {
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

/** Records that a message could not be sanitized. Never takes any content. */
export async function insertNeedsReview(
  tx: OrgTx,
  input: { mailboxId: string; messageId: string; threadId?: string; reason: ReviewReason },
): Promise<void> {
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
