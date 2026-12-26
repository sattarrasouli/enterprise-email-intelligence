import { randomUUID } from "node:crypto";
import { generateDataKey, openTokens, sealTokens, ThreadTokens, unwrapDataKey, wrapDataKey } from "@eei/pii";
import { and, eq, sql } from "drizzle-orm";
import { type Db, type OrgTx, rawDb, withOrg } from "./client.js";
import { toDbError } from "./errors.js";
import { currentOrgId, orgs, piiVault } from "./schema.js";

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
