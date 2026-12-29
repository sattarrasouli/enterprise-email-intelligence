import { count, getTableName, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { type Db, MIGRATIONS_FOLDER, rawDb } from "./client.js";
import { toDbError } from "./errors.js";
import type { MailboxRef } from "./mailboxes.js";
import {
  auditLog,
  digests,
  insights,
  type InsightStatus,
  mailboxes,
  type MailboxStatus,
  messageActions,
  messages,
  type MessageStatus,
  modelRuns,
  orgs,
  pendingMessages,
  piiVault,
  type ReviewReason,
  users,
} from "./schema.js";
import { mailboxGrants, pilotLabels, sessions } from "./schema-access.js";

// Everything here runs as the table owner, which row security does not restrict, and spans all orgs.

const TABLES = [orgs, mailboxes, messages, pendingMessages, piiVault, auditLog, insights, modelRuns, messageActions, digests, users, sessions, mailboxGrants, pilotLabels].map(getTableName);

export type DatabaseCheck = "ok" | "not_migrated" | "not_owner";

/**
 * Whether this version of the code can use the database. Another role than the owner gets no error from
 * the reads that span orgs, just no rows, so it has to be found out here.
 */
export async function checkDatabase(db: Db): Promise<DatabaseCheck> {
  try {
    const { rows } = await rawDb(db).execute<{ owned: boolean }>(sql`
      select pg_has_role(current_user, tableowner, 'USAGE') as owned
      from pg_tables
      where schemaname = 'public' and tablename = any(${sql.param(TABLES)}::text[])
    `);
    if (rows.some((table) => !table.owned)) return "not_owner";
    if (rows.length < TABLES.length) return "not_migrated";

    const applied = await rawDb(db).execute<{ latest: string | null }>(
      sql`select max(created_at)::text as latest from drizzle.__drizzle_migrations`,
    );
    const newest = Math.max(
      ...readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER }).map((migration) => migration.folderMillis),
    );
    return Number(applied.rows[0]?.latest ?? 0) >= newest ? "ok" : "not_migrated";
  } catch (error) {
    throw toDbError(error);
  }
}

export type MailboxOverview = MailboxRef & {
  status: MailboxStatus;
  lastSyncedAt: Date | null;
  messages: { status: MessageStatus; reviewReason: ReviewReason | null; count: number }[];
  /** Messages found but not stored yet, including those Gmail keeps refusing. */
  pending: number;
  analyzed: { status: InsightStatus; count: number }[];
};

/** IDs, states and counts of every mailbox; never an address or text. */
export async function mailboxStatus(db: Db): Promise<MailboxOverview[]> {
  try {
    return await rawDb(db).transaction(
      async (tx) => {
        const boxes = await tx
          .select({
            orgId: mailboxes.orgId,
            mailboxId: mailboxes.id,
            status: mailboxes.status,
            lastSyncedAt: mailboxes.lastSyncedAt,
          })
          .from(mailboxes)
          .orderBy(mailboxes.createdAt, mailboxes.id);
        const stored = await tx
          .select({
            mailboxId: messages.mailboxId,
            status: messages.status,
            reviewReason: messages.reviewReason,
            count: count(),
          })
          .from(messages)
          .groupBy(messages.mailboxId, messages.status, messages.reviewReason)
          .orderBy(messages.status, messages.reviewReason);
        const pending = await tx
          .select({ mailboxId: pendingMessages.mailboxId, count: count() })
          .from(pendingMessages)
          .groupBy(pendingMessages.mailboxId);
        const analyzed = await tx
          .select({ mailboxId: insights.mailboxId, status: insights.status, count: count() })
          .from(insights)
          .groupBy(insights.mailboxId, insights.status)
          .orderBy(insights.status);

        return boxes.map((box) => ({
          ...box,
          messages: stored
            .filter((row) => row.mailboxId === box.mailboxId)
            .map(({ status, reviewReason, count }) => ({ status, reviewReason, count })),
          pending: pending.find((row) => row.mailboxId === box.mailboxId)?.count ?? 0,
          analyzed: analyzed
            .filter((row) => row.mailboxId === box.mailboxId)
            .map(({ status, count }) => ({ status, count })),
        }));
      },
      // One snapshot, so a message moving from pending to stored is counted once.
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  } catch (error) {
    throw toDbError(error);
  }
}
