import {
  type Category,
  type EmailInsight,
  type MailboxSettings,
  MailboxSettingsSchema,
  type OrgSettings,
  type Priority,
  type SanitizedAddress,
  type SanitizedText,
} from "@eei/core";
import { and, asc, count, desc, eq, gte, inArray, sql } from "drizzle-orm";
import type { OrgTx } from "./client.js";
import { readSettings } from "./mailboxes.js";
import {
  currentOrgId,
  digests,
  type DraftStatus,
  insights,
  mailboxes,
  type MailboxStatus,
  messageActions,
  messages,
  type MessageStatus,
  modelRuns,
  type ModelTask,
  orgs,
  pendingMessages,
  piiVault,
  type ReviewReason,
  users,
} from "./schema.js";

export type MailboxSummary = {
  mailboxId: string;
  email: string;
  ownerId: string | null;
  status: MailboxStatus;
  canModify: boolean;
  settings: MailboxSettings;
  lastSyncedAt: Date | null;
};

const mailboxColumns = {
  mailboxId: mailboxes.id,
  email: mailboxes.email,
  ownerId: mailboxes.ownerId,
  status: mailboxes.status,
  canModify: mailboxes.canModify,
  settings: mailboxes.settings,
  lastSyncedAt: mailboxes.lastSyncedAt,
};
const toSummary = <T extends { settings: unknown }>(row: T) => ({
  ...row,
  settings: readSettings(MailboxSettingsSchema, row.settings),
});

/** Under `withUser`: their own and the shared ones. */
export async function listMailboxes(tx: OrgTx): Promise<MailboxSummary[]> {
  return (await tx.select(mailboxColumns).from(mailboxes).orderBy(asc(mailboxes.email))).map(toSummary);
}

export async function findMailbox(tx: OrgTx, by: { id: string } | { email: string }): Promise<MailboxSummary | null> {
  const [row] = await tx
    .select(mailboxColumns)
    .from(mailboxes)
    .where("id" in by ? eq(mailboxes.id, by.id) : eq(mailboxes.email, by.email));
  return row ? toSummary(row) : null;
}

export async function saveMailboxSettings(tx: OrgTx, mailboxId: string, settings: MailboxSettings): Promise<void> {
  await tx.update(mailboxes).set({ settings }).where(eq(mailboxes.id, mailboxId));
}

export async function saveOrgSettings(tx: OrgTx, settings: OrgSettings): Promise<void> {
  await tx.update(orgs).set({ settings }).where(eq(orgs.id, currentOrgId));
}

/** Deletes the mailbox and everything stored about its mail, at once. */
export async function deleteMailbox(tx: OrgTx, mailboxId: string): Promise<void> {
  // Takes insights, actions and most model runs along.
  await tx.delete(messages).where(eq(messages.mailboxId, mailboxId));
  for (const table of [modelRuns, digests, piiVault, pendingMessages]) {
    await tx.delete(table).where(eq(table.mailboxId, mailboxId));
  }
  await tx.delete(mailboxes).where(eq(mailboxes.id, mailboxId));
}

export type MessageFilter = {
  mailboxId?: string | undefined;
  category?: Category | undefined;
  priority?: number | undefined;
  needsReply?: boolean | undefined;
  /** The last row of the page before. */
  after?: { at: Date; id: string } | undefined;
  limit: number;
};

export type MessageRow = {
  id: string;
  mailboxId: string;
  threadId: string | null;
  status: MessageStatus;
  reviewReason: ReviewReason | null;
  from: SanitizedAddress | null;
  subject: SanitizedText | null;
  at: Date;
  category: Category | null;
  priority: Priority | null;
  summary: SanitizedText | null;
  needsReply: boolean | null;
  draftStatus: DraftStatus | null;
};

/** Mail that could not be sanitized has no date of its own. Milliseconds are what a cursor can carry. */
const at = sql<Date>`date_trunc('milliseconds', coalesce(${messages.receivedAt}, ${messages.createdAt}))`.mapWith(
  messages.createdAt,
);
const listColumns = {
  id: messages.id,
  mailboxId: messages.mailboxId,
  threadId: messages.providerThreadId,
  status: messages.status,
  reviewReason: messages.reviewReason,
  from: messages.from,
  subject: messages.subject,
  at,
  category: insights.category,
  priority: insights.priority,
  summary: insights.summary,
  needsReply: insights.needsReply,
  draftStatus: messageActions.draftStatus,
};
const isReceived = sql`not coalesce('SENT' = any(${messages.labels}), false)`;

/** Received mail, newest first. */
export async function listMessages(tx: OrgTx, f: MessageFilter): Promise<MessageRow[]> {
  return tx
    .select(listColumns)
    .from(messages)
    .leftJoin(insights, eq(insights.messageId, messages.id))
    .leftJoin(messageActions, eq(messageActions.messageId, messages.id))
    .where(
      and(
        isReceived,
        f.mailboxId === undefined ? undefined : eq(messages.mailboxId, f.mailboxId),
        f.category === undefined ? undefined : eq(insights.category, f.category),
        f.priority === undefined ? undefined : eq(insights.priority, f.priority as Priority),
        f.needsReply === undefined ? undefined : eq(insights.needsReply, f.needsReply),
        f.after && sql`(${at}, ${messages.id}) < (${f.after.at.toISOString()}::timestamptz, ${f.after.id}::uuid)`,
      ),
    )
    .orderBy(desc(at), desc(messages.id))
    .limit(f.limit);
}

export type MessageDetail = MessageRow & {
  providerMessageId: string;
  text: SanitizedText | null;
  actionItems: EmailInsight["actionItems"] | null;
  deadlines: EmailInsight["deadlines"] | null;
  confidence: number | null;
  model: string | null;
};

export async function getMessage(tx: OrgTx, messageId: string): Promise<MessageDetail | null> {
  const [row] = await tx
    .select({
      ...listColumns,
      providerMessageId: messages.providerMessageId,
      text: messages.text,
      actionItems: insights.actionItems,
      deadlines: insights.deadlines,
      confidence: insights.confidence,
      model: insights.model,
    })
    .from(messages)
    .leftJoin(insights, eq(insights.messageId, messages.id))
    .leftJoin(messageActions, eq(messageActions.messageId, messages.id))
    .where(eq(messages.id, messageId));
  return row ?? null;
}

export type DigestSummary = { id: string; mailboxId: string; day: string; items: number; delivered: boolean };

export async function listDigests(
  tx: OrgTx,
  o: { mailboxId?: string | undefined; limit: number; offset: number },
): Promise<DigestSummary[]> {
  return tx
    .select({
      id: digests.id,
      mailboxId: digests.mailboxId,
      day: digests.day,
      items: sql<number>`jsonb_array_length(${digests.items})`,
      delivered: sql<boolean>`${digests.providerMessageId} is not null`,
    })
    .from(digests)
    .where(o.mailboxId === undefined ? undefined : eq(digests.mailboxId, o.mailboxId))
    .orderBy(desc(digests.day), digests.id)
    .limit(o.limit)
    .offset(o.offset);
}

/** What `openDigest` needs to open it. */
export async function findDigest(tx: OrgTx, digestId: string): Promise<{ mailboxId: string; day: string } | null> {
  const [row] = await tx
    .select({ mailboxId: digests.mailboxId, day: digests.day })
    .from(digests)
    .where(eq(digests.id, digestId));
  return row ?? null;
}

export type UsageRow = {
  day: string;
  task: ModelTask;
  model: string;
  runs: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  /** Null when no price was configured for any of the runs. */
  costUsd: number | null;
  averageMs: number;
};

/** Per day (UTC), task and model. Under `withOrg` for the whole org: only numbers, so admins may see it. */
export async function modelUsage(tx: OrgTx, since: Date): Promise<UsageRow[]> {
  const day = sql<string>`to_char(${modelRuns.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`;
  return tx
    .select({
      day,
      task: modelRuns.task,
      model: modelRuns.model,
      runs: count(),
      failed: sql<number>`(count(*) filter (where ${modelRuns.outcome} <> 'ok'))::int`,
      inputTokens: sql<number>`sum(${modelRuns.inputTokens})::float8`,
      outputTokens: sql<number>`sum(${modelRuns.outputTokens})::float8`,
      costUsd: sql<number | null>`sum(${modelRuns.costUsd})`,
      averageMs: sql<number>`round(avg(${modelRuns.latencyMs}))::int`,
    })
    .from(modelRuns)
    .where(gte(modelRuns.createdAt, since))
    // By position: Postgres does not see that two parameterized expressions are the same.
    .groupBy(sql`1, 2, 3`)
    .orderBy(sql`1 desc, 2, 3`);
}

export type MailboxHealth = {
  mailboxId: string;
  email: string;
  ownerEmail: string | null;
  status: MailboxStatus;
  lastSyncedAt: Date | null;
  messages: number;
  needsReview: number;
  pending: number;
};

/** Every mailbox of the org under `withOrg`, with counts only. */
export async function mailboxHealth(tx: OrgTx): Promise<MailboxHealth[]> {
  const stored = await tx
    .select({
      mailboxId: messages.mailboxId,
      total: count(),
      needsReview: sql<number>`(count(*) filter (where ${messages.status} = 'needs_review'))::int`,
    })
    .from(messages)
    .groupBy(messages.mailboxId);
  const pending = await tx
    .select({ mailboxId: pendingMessages.mailboxId, total: count() })
    .from(pendingMessages)
    .groupBy(pendingMessages.mailboxId);
  const boxes = await tx
    .select({
      mailboxId: mailboxes.id,
      email: mailboxes.email,
      ownerEmail: users.email,
      status: mailboxes.status,
      lastSyncedAt: mailboxes.lastSyncedAt,
    })
    .from(mailboxes)
    .leftJoin(users, eq(users.id, mailboxes.ownerId))
    .orderBy(asc(mailboxes.email));
  return boxes.map((box) => {
    const counts = stored.find((row) => row.mailboxId === box.mailboxId);
    return {
      ...box,
      messages: counts?.total ?? 0,
      needsReview: counts?.needsReview ?? 0,
      pending: pending.find((row) => row.mailboxId === box.mailboxId)?.total ?? 0,
    };
  });
}

export async function listOwnedMailboxes(tx: OrgTx, userId: string): Promise<{ mailboxId: string }[]> {
  return tx.select({ mailboxId: mailboxes.id }).from(mailboxes).where(eq(mailboxes.ownerId, userId));
}

/** For an export: one page of everything stored about these mailboxes' messages, in ID order. */
export async function exportMessages(
  tx: OrgTx,
  o: { mailboxIds: string[]; afterId: string | undefined; limit: number },
) {
  if (o.mailboxIds.length === 0) return [];
  return tx
    .select({
      ...listColumns,
      to: messages.to,
      cc: messages.cc,
      text: messages.text,
      actionItems: insights.actionItems,
      deadlines: insights.deadlines,
    })
    .from(messages)
    .leftJoin(insights, eq(insights.messageId, messages.id))
    .leftJoin(messageActions, eq(messageActions.messageId, messages.id))
    .where(
      and(
        inArray(messages.mailboxId, o.mailboxIds),
        o.afterId === undefined ? undefined : sql`${messages.id} > ${o.afterId}::uuid`,
      ),
    )
    .orderBy(asc(messages.id))
    .limit(o.limit);
}
