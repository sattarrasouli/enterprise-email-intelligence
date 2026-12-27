import { randomUUID } from "node:crypto";
import { generateDataKey, openTokens, sealTokens, ThreadTokens, unwrapDataKey, VaultError, wrapDataKey } from "@eei/pii";
import { and, eq, isNotNull, lt, lte, sql } from "drizzle-orm";
import { type Db, type OrgTx, rawDb, withOrg } from "./client.js";
import { toDbError } from "./errors.js";
import { currentOrgId, digests, messages, orgs, piiVault } from "./schema.js";

const threadKey = (mailboxId: string, threadId: string) => `${mailboxId}:${threadId}`;

/** Creates an org with its own data key, stored only wrapped by the master key. */
export async function createOrg(db: Db, name: string, masterKey: Buffer): Promise<{ orgId: string }> {
  const orgId = randomUUID();
  const wrappedDataKey = wrapDataKey(generateDataKey(), masterKey);
  await withOrg(db, orgId, (tx) => tx.insert(orgs).values({ id: orgId, name, wrappedDataKey }));
  return { orgId };
}

/** Spans all orgs. Runs as the table owner, which row security does not restrict. */
export async function listOrgIds(db: Db): Promise<string[]> {
  try {
    return (await rawDb(db).select({ id: orgs.id }).from(orgs)).map((org) => org.id);
  } catch (error) {
    throw toDbError(error);
  }
}

export async function getDataKey(tx: OrgTx, masterKey: Buffer): Promise<Buffer> {
  const [row] = await tx.select({ wrapped: orgs.wrappedDataKey }).from(orgs).where(eq(orgs.id, currentOrgId));
  if (!row) throw new Error("org not found");
  return unwrapDataKey(row.wrapped, masterKey);
}

/** Holds the thread until the transaction ends, so parallel messages cannot give one token two meanings. */
export async function lockThread(tx: OrgTx, mailboxId: string, threadId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${threadKey(mailboxId, threadId)}, 0))`);
}

export async function loadTokens(
  tx: OrgTx,
  mailboxId: string,
  threadId: string,
  dataKey: Buffer,
): Promise<ThreadTokens> {
  const [row] = await tx
    .select({ sealed: piiVault.sealedTokens })
    .from(piiVault)
    .where(and(eq(piiVault.mailboxId, mailboxId), eq(piiVault.providerThreadId, threadId)));
  return row ? openTokens(row.sealed, dataKey, threadKey(mailboxId, threadId)) : new ThreadTokens();
}

/**
 * The tokens a stored message was written with; none once they have expired. A thread that goes on after
 * that starts counting anew, so its present `[PERSON_1]` can be somebody else than the one in older mail.
 */
export async function loadTokensOfMessage(tx: OrgTx, messageId: string, dataKey: Buffer): Promise<ThreadTokens> {
  const [row] = await tx
    .select({ sealed: piiVault.sealedTokens, mailboxId: messages.mailboxId, threadId: piiVault.providerThreadId })
    .from(messages)
    .innerJoin(
      piiVault,
      and(
        eq(piiVault.mailboxId, messages.mailboxId),
        eq(piiVault.providerThreadId, messages.providerThreadId),
        // Both are written in one transaction, so a message is never older than its own tokens.
        lte(piiVault.createdAt, messages.createdAt),
      ),
    )
    .where(eq(messages.id, messageId));
  return row ? openTokens(row.sealed, dataKey, threadKey(row.mailboxId, row.threadId)) : new ThreadTokens();
}

/** Deletes the real values of threads and digests without activity for this many days. Returns how many. */
export async function expireTokens(tx: OrgTx, days: number): Promise<number> {
  const limit = sql`now() - make_interval(days => ${days})`;
  const threads = await tx.delete(piiVault).where(lt(piiVault.lastActivityAt, limit)).returning({ id: piiVault.id });
  const old = await tx
    .update(digests)
    .set({ sealedTokens: null })
    .where(and(lt(digests.coveredUntil, limit), isNotNull(digests.sealedTokens)))
    .returning({ id: digests.id });
  return threads.length + old.length;
}

/** Gives every org's data key a new master key, all of them or none. The data itself stays as it is. */
export async function rotateMasterKey(db: Db, oldKey: Buffer, newKey: Buffer): Promise<number> {
  try {
    return await rawDb(db).transaction(async (tx) => {
      const rows = await tx.select({ id: orgs.id, wrapped: orgs.wrappedDataKey }).from(orgs).for("update");
      for (const { id, wrapped } of rows) {
        const wrappedDataKey = wrapDataKey(unwrapDataKey(wrapped, oldKey), newKey);
        await tx.update(orgs).set({ wrappedDataKey }).where(eq(orgs.id, id));
      }
      return rows.length;
    });
  } catch (error) {
    throw error instanceof VaultError ? error : toDbError(error);
  }
}

/** Replaces the thread's tokens; call `lockThread` before loading them. */
export async function saveTokens(
  tx: OrgTx,
  mailboxId: string,
  threadId: string,
  tokens: ThreadTokens,
  dataKey: Buffer,
): Promise<void> {
  const sealedTokens = sealTokens(tokens, dataKey, threadKey(mailboxId, threadId));
  await tx
    .insert(piiVault)
    .values({ mailboxId, providerThreadId: threadId, sealedTokens })
    .onConflictDoUpdate({
      target: [piiVault.mailboxId, piiVault.providerThreadId],
      set: { sealedTokens, lastActivityAt: sql`now()` },
    });
}
