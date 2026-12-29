import { and, asc, count, eq, gt, isNull, lte, sql } from "drizzle-orm";
import { type Db, type OrgTx, rawDb } from "./client.js";
import { toDbError } from "./errors.js";
import { mailboxes, type Role, users } from "./schema.js";
import { mailboxGrants, sessions } from "./schema-access.js";

export type User = { orgId: string; userId: string; email: string; role: Role };

const userColumns = { orgId: users.orgId, userId: users.id, email: users.email, role: users.role };

/**
 * The invited person behind a Google account whose address Google has verified, or null. The first
 * sign-in ties the invitation to the account; from then on the address no longer matters. Also makes them
 * the owner of a mailbox with their address that has none. Spans orgs, since the org is not known yet.
 */
export async function signInUser(db: Db, account: { sub: string; email: string }): Promise<User | null> {
  try {
    return await rawDb(db).transaction(async (tx) => {
      const email = account.email.toLowerCase();
      let [user] = await tx.select(userColumns).from(users).where(eq(users.googleSub, account.sub));
      if (!user) {
        [user] = await tx
          .update(users)
          .set({ googleSub: account.sub })
          .where(and(eq(users.email, email), isNull(users.googleSub)))
          .returning(userColumns);
      }
      if (!user) return null;
      await tx
        .update(mailboxes)
        .set({ ownerId: user.userId })
        .where(and(eq(mailboxes.orgId, user.orgId), eq(mailboxes.email, email), isNull(mailboxes.ownerId)));
      return user;
    });
  } catch (error) {
    throw toDbError(error);
  }
}

/** Also clears away sessions that have expired. */
export async function createSession(
  db: Db,
  session: { orgId: string; userId: string; tokenHash: string; expiresAt: Date },
): Promise<void> {
  try {
    await rawDb(db).delete(sessions).where(lte(sessions.expiresAt, sql`now()`));
    await rawDb(db).insert(sessions).values(session);
  } catch (error) {
    throw toDbError(error);
  }
}

/** With the role as it is now, so that a change counts at once. */
export async function findSession(db: Db, tokenHash: string): Promise<User | null> {
  try {
    const [user] = await rawDb(db)
      .select(userColumns)
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, sql`now()`)));
    return user ?? null;
  } catch (error) {
    throw toDbError(error);
  }
}

export async function deleteSession(db: Db, tokenHash: string): Promise<void> {
  try {
    await rawDb(db).delete(sessions).where(eq(sessions.tokenHash, tokenHash));
  } catch (error) {
    throw toDbError(error);
  }
}

/** Null when the address is taken, in this org or another. */
export async function addUser(tx: OrgTx, input: { email: string; role: Role }): Promise<{ userId: string } | null> {
  const [row] = await tx
    .insert(users)
    .values({ email: input.email.toLowerCase(), role: input.role })
    .onConflictDoNothing({ target: users.email })
    .returning({ userId: users.id });
  return row ?? null;
}

export type Member = { userId: string; email: string; role: Role; signedIn: boolean; mailboxes: number };

export async function listUsers(tx: OrgTx): Promise<Member[]> {
  return tx
    .select({
      userId: users.id,
      email: users.email,
      role: users.role,
      signedIn: sql<boolean>`${users.googleSub} is not null`,
      mailboxes: count(mailboxes.id),
    })
    .from(users)
    .leftJoin(mailboxes, eq(mailboxes.ownerId, users.id))
    .groupBy(users.id)
    .orderBy(asc(users.email));
}

export async function getUser(tx: OrgTx, userId: string): Promise<{ role: Role } | null> {
  const [row] = await tx.select({ role: users.role }).from(users).where(eq(users.id, userId));
  return row ?? null;
}

/** Whether somebody else is an owner too. Locks the owners, so two of them cannot leave at the same time. */
export async function hasOtherOwner(tx: OrgTx, userId: string): Promise<boolean> {
  const owners = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, "owner"))
    .orderBy(users.id)
    .for("update");
  return owners.some((owner) => owner.id !== userId);
}

export async function setRole(tx: OrgTx, userId: string, role: Role): Promise<void> {
  await tx.update(users).set({ role }).where(eq(users.id, userId));
}

/** Their mailboxes have to be deleted first. Sessions and shares go with them. */
export async function deleteUser(tx: OrgTx, userId: string): Promise<void> {
  await tx.delete(users).where(eq(users.id, userId));
}

export async function listGrants(tx: OrgTx, mailboxId: string): Promise<{ userId: string; email: string }[]> {
  return tx
    .select({ userId: users.id, email: users.email })
    .from(mailboxGrants)
    .innerJoin(users, eq(users.id, mailboxGrants.userId))
    .where(eq(mailboxGrants.mailboxId, mailboxId))
    .orderBy(asc(users.email));
}

/** Null when nobody in the org has this address. */
export async function addGrant(tx: OrgTx, mailboxId: string, email: string): Promise<{ userId: string } | null> {
  const [user] = await tx.select({ userId: users.id }).from(users).where(eq(users.email, email.toLowerCase()));
  if (!user) return null;
  await tx.insert(mailboxGrants).values({ mailboxId, userId: user.userId }).onConflictDoNothing();
  return user;
}

export async function removeGrant(tx: OrgTx, mailboxId: string, userId: string): Promise<boolean> {
  const removed = await tx
    .delete(mailboxGrants)
    .where(and(eq(mailboxGrants.mailboxId, mailboxId), eq(mailboxGrants.userId, userId)))
    .returning({ userId: mailboxGrants.userId });
  return removed.length > 0;
}
