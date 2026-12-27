import type { Category, Priority } from "@eei/core";
import { openTokens, sealTokens, type ThreadTokens } from "@eei/pii";
import { and, desc, eq, gt, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type { OrgTx } from "./client.js";
import { SENT_LABEL } from "./insights.js";
import { type DigestItem, digests, type DraftStatus, insights, messageActions, messages } from "./schema.js";

const notSent = sql`not coalesce(${SENT_LABEL} = any(${messages.labels}), false)`;
/** A model has described it, or nobody can. */
const isDecided = or(isNotNull(insights.messageId), eq(messages.status, "needs_review"));

/** Provider IDs of messages that still need labels or a draft, newest first. */
export async function listUnacted(tx: OrgTx, mailboxId: string, limit: number): Promise<string[]> {
  const rows = await tx
    .select({ id: messages.providerMessageId })
    .from(messages)
    .leftJoin(insights, eq(insights.messageId, messages.id))
    .leftJoin(messageActions, eq(messageActions.messageId, messages.id))
    .where(and(eq(messages.mailboxId, mailboxId), isDecided, notSent, isNull(messageActions.finishedAt)))
    .orderBy(desc(messages.createdAt))
    .limit(limit);
  return rows.map((row) => row.id);
}

export type ActionInput = {
  messageId: string;
  needsReview: boolean;
  category: Category | null;
  priority: Priority | null;
  needsReply: boolean;
  draftStatus: DraftStatus;
};

/** Null when there is nothing to do, or not yet. */
export async function getActionInput(
  tx: OrgTx,
  mailboxId: string,
  providerMessageId: string,
): Promise<ActionInput | null> {
  const [row] = await tx
    .select({
      messageId: messages.id,
      messageStatus: messages.status,
      insightStatus: insights.status,
      category: insights.category,
      priority: insights.priority,
      needsReply: insights.needsReply,
      draftStatus: messageActions.draftStatus,
    })
    .from(messages)
    .leftJoin(insights, eq(insights.messageId, messages.id))
    .leftJoin(messageActions, eq(messageActions.messageId, messages.id))
    .where(
      and(
        eq(messages.mailboxId, mailboxId),
        eq(messages.providerMessageId, providerMessageId),
        isDecided,
        notSent,
        isNull(messageActions.finishedAt),
      ),
    );
  if (!row) return null;
  return {
    messageId: row.messageId,
    needsReview: row.messageStatus === "needs_review" || row.insightStatus === "needs_review",
    category: row.category,
    priority: row.priority,
    needsReply: row.needsReply ?? false,
    draftStatus: row.draftStatus ?? "none",
  };
}

export async function saveAction(
  tx: OrgTx,
  key: { mailboxId: string; messageId: string },
  change: { draftStatus?: DraftStatus; draftId?: string; finished?: boolean },
): Promise<void> {
  const values = {
    ...(change.draftStatus !== undefined && { draftStatus: change.draftStatus }),
    ...(change.draftId !== undefined && { draftId: change.draftId }),
    ...(change.finished && { finishedAt: sql`now()` }),
  };
  await tx
    .insert(messageActions)
    .values({ ...key, ...values })
    .onConflictDoUpdate({ target: messageActions.messageId, set: { mailboxId: key.mailboxId, ...values } });
}

/** Whether the owner has written in the thread after this moment. */
export async function hasOwnerReply(tx: OrgTx, mailboxId: string, threadId: string, after: Date): Promise<boolean> {
  const rows = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.mailboxId, mailboxId),
        eq(messages.providerThreadId, threadId),
        gt(messages.receivedAt, after),
        sql`${SENT_LABEL} = any(${messages.labels})`,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export type DigestSource = Omit<DigestItem, "messageId"> & { messageId: string; threadId: string };

/** Mail that arrives while the provider is away is analyzed late; older mail is a backfill, not news. */
const LATE_MS = 48 * 3_600_000;

/** What was analyzed during this time and matters most, most urgent first. */
export async function listForDigest(
  tx: OrgTx,
  mailboxId: string,
  from: Date,
  until: Date,
  limit: number,
): Promise<DigestSource[]> {
  const rows = await tx
    .select({
      messageId: messages.id,
      threadId: messages.providerThreadId,
      priority: insights.priority,
      category: insights.category,
      summary: insights.summary,
      needsReply: insights.needsReply,
    })
    .from(insights)
    .innerJoin(messages, eq(messages.id, insights.messageId))
    .where(
      and(
        eq(insights.mailboxId, mailboxId),
        eq(insights.status, "ok"),
        gt(insights.createdAt, from),
        lte(insights.createdAt, until),
        gt(messages.receivedAt, new Date(from.getTime() - LATE_MS)),
      ),
    )
    .orderBy(insights.priority, desc(insights.needsReply), desc(messages.receivedAt))
    .limit(limit);
  // Never null for status ok.
  return rows as DigestSource[];
}

export type Digest = {
  id: string;
  day: string;
  overview: string | null;
  items: DigestItem[];
  coveredUntil: Date;
  providerMessageId: string | null;
};

const digestColumns = {
  id: digests.id,
  day: digests.day,
  overview: digests.overview,
  items: digests.items,
  coveredUntil: digests.coveredUntil,
  providerMessageId: digests.providerMessageId,
};
const digestContext = (mailboxId: string, day: string) => `digest:${mailboxId}:${day}`;

export async function getLatestDigest(tx: OrgTx, mailboxId: string): Promise<Digest | null> {
  const [row] = await tx
    .select(digestColumns)
    .from(digests)
    .where(eq(digests.mailboxId, mailboxId))
    .orderBy(desc(digests.day))
    .limit(1);
  return row ?? null;
}

/** With the tokens its texts use, or null for them once they have expired. */
export async function openDigest(
  tx: OrgTx,
  mailboxId: string,
  day: string,
  dataKey: Buffer,
): Promise<{ digest: Digest; tokens: ThreadTokens | null } | null> {
  const [row] = await tx
    .select({ ...digestColumns, sealed: digests.sealedTokens })
    .from(digests)
    .where(and(eq(digests.mailboxId, mailboxId), eq(digests.day, day)));
  if (!row) return null;
  const { sealed, ...digest } = row;
  return { digest, tokens: sealed === null ? null : openTokens(sealed, dataKey, digestContext(mailboxId, day)) };
}

/** Keeps a digest that is there already. */
export async function insertDigest(
  tx: OrgTx,
  digest: { mailboxId: string; day: string; items: DigestItem[]; coveredUntil: Date } & Pick<
    typeof digests.$inferInsert,
    "overview"
  >,
  tokens: ThreadTokens,
  dataKey: Buffer,
): Promise<void> {
  await tx
    .insert(digests)
    .values({ ...digest, sealedTokens: sealTokens(tokens, dataKey, digestContext(digest.mailboxId, digest.day)) })
    .onConflictDoNothing({ target: [digests.mailboxId, digests.day] });
}

export async function markDigestDelivered(tx: OrgTx, digestId: string, providerMessageId: string): Promise<void> {
  await tx.update(digests).set({ providerMessageId }).where(eq(digests.id, digestId));
}
