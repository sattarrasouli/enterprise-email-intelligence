import { randomBytes } from "node:crypto";
import pg from "pg";
import { createDb, type Db, migrateDb } from "./client.js";

// Advisory locks are per database, so everyone locks the shared base database.
const MIGRATE_LOCK = 7_316_001;

/**
 * For `describe.skipIf`. False under CI even without a URL, so `createTestDb` throws there
 * instead of the suite being skipped silently.
 */
export const skipDbTests = !process.env.EEI_TEST_DATABASE_URL && !process.env.CI;

/** Creates and migrates a private `eei_test_<random>` database next to EEI_TEST_DATABASE_URL. */
export async function createTestDb(): Promise<{ db: Db; url: string; drop(): Promise<void> }> {
  const baseUrl = process.env.EEI_TEST_DATABASE_URL;
  if (!baseUrl) throw new Error("EEI_TEST_DATABASE_URL is not set");
  const name = `eei_test_${randomBytes(8).toString("hex")}`;
  const target = new URL(baseUrl);
  target.pathname = `/${name}`;
  const url = target.href;

  const dropDatabase = () => withClient(baseUrl, (c) => c.query(`drop database if exists ${name} with (force)`));

  await withClient(baseUrl, async (c) => {
    // Roles are cluster-wide: parallel migrations would race on CREATE ROLE and GRANT.
    // Closing the connection releases the lock.
    await c.query("select pg_advisory_lock($1)", [MIGRATE_LOCK]);
    await c.query(`create database ${name}`);
    try {
      await migrateDb(url);
    } catch (error) {
      await dropDatabase();
      throw error;
    }
  });

  const db = createDb(url);
  return {
    db,
    url,
    async drop() {
      await db.close();
      await dropDatabase();
    },
  };
}

async function withClient(url: string, fn: (client: pg.Client) => Promise<unknown>): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await fn(client);
  } finally {
    await client.end();
  }
}
