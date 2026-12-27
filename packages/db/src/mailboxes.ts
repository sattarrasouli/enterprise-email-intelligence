import { type MailboxSettings, MailboxSettingsSchema, type OrgSettings, OrgSettingsSchema } from "@eei/core";
import { openSecret, sealSecret } from "@eei/pii";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { type Db, type OrgTx, rawDb } from "./client.js";
import { toDbError } from "./errors.js";
import { writeAudit } from "./audit.js";
import { currentOrgId, mailboxes, type MailboxStatus, orgs } from "./schema.js";

export type MailboxRef = { orgId: string; mailboxId: string };

export type Mailbox = {
  mailboxId: string;
  email: string;
  refreshToken: string;
  historyId: string;
  status: MailboxStatus;
  /** Goes up with every reconnect. */
  connectionVersion: number;
  canModify: boolean;
  settings: MailboxSettings;
  createdAt: Date;
  backfilledAt: Date | null;
  lastSyncedAt: Date | null;
};

// BigInt() alone would accept "" and "0x10".
const historyIdSchema = z.string().regex(/^\d+$/).transform(BigInt);

const tokenContext = (email: string) => `mailbox:${email}`;

/** Spans all orgs. Runs as the table owner, which row security does not restrict. */
export async function listActiveMailboxes(db: Db): Promise<MailboxRef[]> {
  try {
    return await rawDb(db)
      .select({ orgId: mailboxes.orgId, mailboxId: mailboxes.id })
      .from(mailboxes)
      .where(eq(mailboxes.status, "active"));
  } catch (error) {
    throw toDbError(error);
  }
}

/**
 * Finds the active mailbox with this address, ignoring case. Spans all orgs, like `listActiveMailboxes`;
 * if several orgs connected the same address, the oldest mailbox is returned.
 */
export async function findMailboxByEmail(db: Db, email: string): Promise<MailboxRef | null> {
  try {
    const [row] = await rawDb(db)
      .select({ orgId: mailboxes.orgId, mailboxId: mailboxes.id })
      .from(mailboxes)
      // Addresses are stored in lower case.
      .where(and(eq(mailboxes.email, email.toLowerCase()), eq(mailboxes.status, "active")))
      .orderBy(mailboxes.createdAt)
      .limit(1);
    return row ?? null;
  } catch (error) {
    throw toDbError(error);
  }
}

/** Connects a mailbox, or reconnects it with a new token while keeping its cursor. */
export async function upsertMailbox(
  tx: OrgTx,
  input: { email: string; refreshToken: string; historyId: string; canModify?: boolean; ownerId?: string },
  dataKey: Buffer,
): Promise<{ mailboxId: string }> {
  const sealedRefreshToken = sealSecret(input.refreshToken, dataKey, tokenContext(input.email));
  const canModify = input.canModify ?? false;
  const owner = input.ownerId === undefined ? {} : { ownerId: input.ownerId };
  const [row] = await tx
    .insert(mailboxes)
    .values({ email: input.email, ...owner, sealedRefreshToken, canModify, historyId: historyIdSchema.parse(input.historyId) })
    .onConflictDoUpdate({
      target: [mailboxes.orgId, mailboxes.email],
      set: {
        ...owner,
        sealedRefreshToken,
        canModify,
        status: "active",
        connectionVersion: sql`${mailboxes.connectionVersion} + 1`,
        updatedAt: sql`now()`,
      },
    })
    .returning({ mailboxId: mailboxes.id });
  if (!row) throw new Error("mailbox upsert returned no row");
  await writeAudit(tx, { action: "mailbox.connected", subjectId: row.mailboxId, actorId: input.ownerId ?? null });
  return row;
}

export async function getMailbox(tx: OrgTx, mailboxId: string, dataKey: Buffer): Promise<Mailbox | null> {
  const [row] = await tx.select().from(mailboxes).where(eq(mailboxes.id, mailboxId));
  if (!row) return null;
  return {
    mailboxId: row.id,
    email: row.email,
    refreshToken: openSecret(row.sealedRefreshToken, dataKey, tokenContext(row.email)),
    historyId: row.historyId.toString(),
    status: row.status,
    connectionVersion: row.connectionVersion,
    canModify: row.canModify,
    settings: readSettings(MailboxSettingsSchema, row.settings),
    createdAt: row.createdAt,
    backfilledAt: row.backfilledAt,
    lastSyncedAt: row.lastSyncedAt,
  };
}

/** Moves the history cursor forward; an older `historyId` leaves it where it is. */
export async function advanceCursor(tx: OrgTx, mailboxId: string, historyId: string, syncedAt: Date): Promise<void> {
  const next = historyIdSchema.parse(historyId);
  await tx
    .update(mailboxes)
    .set({
      historyId: sql`greatest(${mailboxes.historyId}, ${next}::bigint)`,
      lastSyncedAt: syncedAt,
      updatedAt: sql`now()`,
    })
    .where(eq(mailboxes.id, mailboxId));
}

export async function markBackfilled(tx: OrgTx, mailboxId: string): Promise<void> {
  await tx
    .update(mailboxes)
    .set({ backfilledAt: sql`now()`, updatedAt: sql`now()` })
    .where(eq(mailboxes.id, mailboxId));
}

/** Does nothing if the mailbox was reconnected since `connectionVersion` was read. */
export async function markNeedsReauth(tx: OrgTx, mailboxId: string, connectionVersion: number): Promise<void> {
  await tx
    .update(mailboxes)
    .set({ status: "needs_reauth", updatedAt: sql`now()` })
    .where(and(eq(mailboxes.id, mailboxId), eq(mailboxes.connectionVersion, connectionVersion)));
}

/** Settings that an older or newer version wrote and this one cannot read count as not set. */
export function readSettings<T>(schema: z.ZodType<T>, stored: unknown): T {
  const parsed = schema.safeParse(stored);
  return parsed.success ? parsed.data : schema.parse({});
}

export async function getOrgSettings(tx: OrgTx): Promise<OrgSettings> {
  const [row] = await tx.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, currentOrgId));
  if (!row) throw new Error("org not found");
  return readSettings(OrgSettingsSchema, row.settings);
}
