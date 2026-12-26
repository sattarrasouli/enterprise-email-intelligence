import { ConnectorError, OAuthError } from "@eei/connectors";
import { ConfigError } from "@eei/core";
import { checkDatabase, createDb, type Db, DbError } from "@eei/db";
import { LocalityError } from "@eei/llm";

/** For problems the user can fix. The message is fixed text, so it is safe to print. */
export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserError";
  }
}

const DATABASE_PROBLEMS = {
  not_migrated: "The database is not migrated. Run: pnpm db:migrate",
  not_owner: "DATABASE_URL must log in as the role that owns the tables, the one that ran the migrations.",
};

/** Connects to a database that this version of the code can use, or rejects and leaves nothing open. */
export async function openDatabase(url: string): Promise<Db> {
  const db = createDb(url);
  try {
    const state = await checkDatabase(db);
    if (state !== "ok") throw new UserError(DATABASE_PROBLEMS[state]);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

/** One line for the terminal. Unknown errors are not described: they may quote mail content or secrets. */
export function describeError(error: unknown): string {
  // A ConfigError names the settings, never their values.
  if (error instanceof UserError || error instanceof ConfigError) return error.message;
  if (error instanceof LocalityError) return "LLM_SANITIZE must name a model that runs locally.";
  if (error instanceof OAuthError) {
    return error.code === "aborted"
      ? "Connecting was cancelled or took longer than 10 minutes. Nothing was stored."
      : `Google sign-in failed (${error.code}). Nothing was stored.`;
  }
  if (error instanceof ConnectorError) return `The Gmail request failed (${error.code}).`;
  if (error instanceof DbError) return `The database failed (${error.code}).`;
  return "Unexpected failure (internal).";
}
