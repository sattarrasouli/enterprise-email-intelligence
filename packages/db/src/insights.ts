import type { EmailInsight, SanitizedAddress, SanitizedText } from "@eei/core";
import { and, asc, count, desc, eq, isNull, lt, ne, sql } from "drizzle-orm";
import type { OrgTx } from "./client.js";
import { insights, messages, type ModelOutcome, modelRuns, type ModelTask, piiVault } from "./schema.js";

/** Gmail's label for mail the owner wrote. It is read for context, never analyzed or answered. */
export const SENT_LABEL = "SENT";

export type StoredEmail = {
  id: string;
  providerMessageId: string;
  threadId: string;
  from: SanitizedAddress;
  subject: SanitizedText;
  text: SanitizedText;
  receivedAt: Date;
  fromOwner: boolean;
};

const isSent = sql<boolean>`coalesce(${SENT_LABEL} = any(${messages.labels}), false)`;
const emailColumns = {
  id: messages.id,
  providerMessageId: messages.providerMessageId,
  threadId: messages.providerThreadId,
  from: messages.from,
  subject: messages.subject,
  text: messages.text,
  receivedAt: messages.receivedAt,
  fromOwner: isSent,
};
type EmailRow = { [K in keyof StoredEmail]: StoredEmail[K] | null };

/** A `sanitized` row always has all of these; the columns allow null for `needs_review`. */
function toStoredEmail(row: EmailRow): StoredEmail {
  if (Object.values(row).includes(null)) throw new Error("incomplete message");
  return row as StoredEmail;
}

/** Provider IDs of stored mail that no model has looked at yet, newest first. */
export async function listUnanalyzed(tx: OrgTx, mailboxId: string, limit: number): Promise<string[]> {
  const rows = await tx
    .select({ id: messages.providerMessageId })
    .from(messages)
    .leftJoin(insights, eq(insights.messageId, messages.id))
    .where(
      and(
        eq(messages.mailboxId, mailboxId),
        eq(messages.status, "sanitized"),
        isNull(insights.messageId),
        sql`not ${isSent}`,
      ),
    )
    .orderBy(desc(messages.receivedAt))
    .limit(limit);
  return rows.map((row) => row.id);
}

/** Null when it is not stored, was not sanitized, or was written by the owner. */
export async function getReceivedEmail(
  tx: OrgTx,
  mailboxId: string,
  providerMessageId: string,
): Promise<StoredEmail | null> {
  const [row] = await tx
    .select(emailColumns)
    .from(messages)
    .where(
      and(
        eq(messages.mailboxId, mailboxId),
        eq(messages.providerMessageId, providerMessageId),
        eq(messages.status, "sanitized"),
        sql`not ${isSent}`,
      ),
    );
  return row ? toStoredEmail(row) : null;
}

/**
 * The last `limit` messages of the thread before this one, oldest first. Leaves out those whose tokens have
 * expired: the same token may mean somebody else in them.
 */
export async function listEarlier(tx: OrgTx, mailboxId: string, email: StoredEmail, limit: number): Promise<StoredEmail[]> {
  const rows = await tx
    .select(emailColumns)
    .from(messages)
    .where(
      and(
        eq(messages.mailboxId, mailboxId),
        eq(messages.providerThreadId, email.threadId),
        eq(messages.status, "sanitized"),
        ne(messages.id, email.id),
        lt(messages.receivedAt, email.receivedAt),
        sql`exists (select 1 from ${piiVault} where ${piiVault.mailboxId} = ${messages.mailboxId}
          and ${piiVault.providerThreadId} = ${messages.providerThreadId} and ${piiVault.createdAt} <= ${messages.createdAt})`,
      ),
    )
    .orderBy(desc(messages.receivedAt), asc(messages.id))
    .limit(limit);
  return rows.reverse().map(toStoredEmail);
}

export async function hasInsight(tx: OrgTx, messageId: string): Promise<boolean> {
  const rows = await tx.select({ id: insights.messageId }).from(insights).where(eq(insights.messageId, messageId));
  return rows.length > 0;
}

/** Keeps an insight that is there already. Null: no model gave a usable answer. */
export async function insertInsight(
  tx: OrgTx,
  key: { mailboxId: string; messageId: string; model: string },
  insight: EmailInsight | null,
): Promise<void> {
  await tx
    .insert(insights)
    .values({ ...key, ...(insight ? { status: "ok", ...insight } : { status: "needs_review" }) })
    .onConflictDoNothing({ target: insights.messageId });
}

/** Forgets insights without an answer, so that these messages are analyzed again. Returns how many. */
export async function retryUnanswered(tx: OrgTx, mailboxId?: string): Promise<number> {
  const found = await tx
    .delete(insights)
    .where(and(eq(insights.status, "needs_review"), mailboxId === undefined ? undefined : eq(insights.mailboxId, mailboxId)))
    .returning({ messageId: insights.messageId });
  if (found.length > 0) {
    // The failures counted so far would end the new attempt at once.
    await tx.delete(modelRuns).where(
      and(
        // One array parameter: a parameter per id could exceed Postgres's limit of 65,535.
        sql`${modelRuns.messageId} = any(${sql.param(found.map((row) => row.messageId))}::uuid[])`,
        eq(modelRuns.task, "analyze"),
        ne(modelRuns.outcome, "ok"),
      ),
    );
  }
  return found.length;
}

export type ModelRun = {
  mailboxId: string;
  messageId?: string;
  task: ModelTask;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  latencyMs: number;
  outcome: ModelOutcome;
};

export async function insertModelRun(tx: OrgTx, run: ModelRun): Promise<void> {
  await tx.insert(modelRuns).values(run);
}

export async function countFailedRuns(tx: OrgTx, messageId: string, task: ModelTask): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(modelRuns)
    .where(and(eq(modelRuns.messageId, messageId), eq(modelRuns.task, task), ne(modelRuns.outcome, "ok")));
  return row?.n ?? 0;
}
