import { desc, eq, sql } from "drizzle-orm";
import type { OrgTx } from "./client.js";
import { auditLog, users } from "./schema.js";

export const AUDIT_ACTIONS = [
  "mailbox.connected",
  "mailbox.deleted",
  "mailbox.settings_changed",
  "mailbox.shared",
  "mailbox.unshared",
  "message.revealed",
  "digest.revealed",
  "org.settings_changed",
  "user.invited",
  "user.role_changed",
  "user.removed",
  "user.exported",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export type AuditEntry = { action: AuditAction; subjectId: string; actorId: string | null };

/** IDs only, never an address or text. */
export async function writeAudit(tx: OrgTx, entry: AuditEntry): Promise<void> {
  await tx.insert(auditLog).values(entry);
}

export type AuditRow = AuditEntry & { id: string; actorEmail: string | null; createdAt: Date };

/** Newest first. */
export async function listAudit(tx: OrgTx, page: { limit: number; offset: number }): Promise<AuditRow[]> {
  return tx
    .select({
      id: auditLog.id,
      action: sql<AuditAction>`${auditLog.action}`,
      subjectId: auditLog.subjectId,
      actorId: auditLog.actorId,
      actorEmail: users.email,
      createdAt: auditLog.createdAt,
    })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorId))
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(page.limit)
    .offset(page.offset);
}
