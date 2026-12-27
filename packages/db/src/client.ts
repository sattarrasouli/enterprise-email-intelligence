import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { z } from "zod";
import { isQueryError, toDbError } from "./errors.js";

const RAW = Symbol("raw");
// Resolves from both src/ and dist/.
export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../migrations", import.meta.url));

const uuidSchema = z.uuid();

/** A connection pool. Outside this package data is reachable only through `withOrg` and the repositories. */
export type Db = {
  readonly [RAW]: NodePgDatabase;
  close(): Promise<void>;
};

/** A transaction limited to one org by row-level security. */
export type OrgTx = Parameters<Parameters<NodePgDatabase["transaction"]>[0]>[0];

/** `url` must log in as the role that ran the migrations: reads that span orgs rely on table ownership. */
export function createDb(url: string): Db {
  const pool = new pg.Pool({ connectionString: url });
  // Without listeners a dropped connection, idle or checked out, crashes the process.
  // The running or next query still rejects, so nothing is hidden.
  pool.on("error", () => {});
  pool.on("connect", (client) => client.on("error", () => {}));
  return { [RAW]: drizzle({ client: pool }), close: () => pool.end() };
}

/** Package-internal: queries made with this run as the table owner and bypass row security. */
export function rawDb(db: Db): NodePgDatabase {
  return db[RAW];
}

export async function migrateDb(url: string): Promise<void> {
  const client = await connect(url);
  try {
    await migrate(drizzle({ client }), { migrationsFolder: MIGRATIONS_FOLDER });
  } catch (error) {
    throw isQueryError(error) ? toDbError(error) : error;
  } finally {
    await client.end();
  }
}

async function connect(url: string): Promise<pg.Client> {
  try {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    return client;
  } catch (error) {
    throw toDbError(error);
  }
}

/**
 * Runs `fn` in one transaction that can only see and write rows of `orgId`.
 * Database failures reject with `DbError`; any other error thrown by `fn` passes through unchanged.
 */
export function withOrg<T>(db: Db, orgId: string, fn: (tx: OrgTx) => Promise<T>): Promise<T> {
  return withScope(db, orgId, null, fn);
}

/** Like `withOrg`, but of mail and everything made from it only what this person may see. */
export function withUser<T>(db: Db, who: { orgId: string; userId: string }, fn: (tx: OrgTx) => Promise<T>): Promise<T> {
  return withScope(db, who.orgId, uuidSchema.parse(who.userId), fn);
}

async function withScope<T>(
  db: Db,
  orgId: string,
  userId: string | null,
  fn: (tx: OrgTx) => Promise<T>,
): Promise<T> {
  const id = uuidSchema.parse(orgId);
  let thrown: { error: unknown } | undefined;
  try {
    return await rawDb(db).transaction(async (tx) => {
      // All settings are transaction-local, so the pooled connection is clean afterwards.
      await tx.execute(sql`set local role eei_app`);
      await tx.execute(sql`select set_config('app.org_id', ${id}, true), set_config('app.user_id', ${userId ?? ""}, true)`);
      try {
        return await fn(tx);
      } catch (error) {
        thrown = { error };
        throw error;
      }
    });
  } catch (error) {
    // A failed rollback replaces the error from `fn`; report the first one.
    if (thrown && !isQueryError(thrown.error)) throw thrown.error;
    throw toDbError(thrown ? thrown.error : error);
  }
}
