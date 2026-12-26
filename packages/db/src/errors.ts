import { DrizzleQueryError } from "drizzle-orm";
import pg from "pg";

// SQLSTATE class 08, "connection exception".
const CONNECTION_EXCEPTION = "08000";

/**
 * A database failure without its details: query parameters, connection URLs and Postgres `detail`
 * can hold stored values or secrets. The original error is deliberately not attached as `cause`.
 */
export class DbError extends Error {
  /** SQLSTATE, or a Node.js code such as `ECONNREFUSED`. */
  readonly code?: string;
  readonly constraint?: string;

  constructor(info: { code?: string; constraint?: string }) {
    super("database error");
    this.name = "DbError";
    if (info.code !== undefined) this.code = info.code;
    if (info.constraint !== undefined) this.constraint = info.constraint;
  }
}

/** True for errors raised by running a query, as opposed to errors thrown by the code around it. */
export function isQueryError(error: unknown): boolean {
  return error instanceof DrizzleQueryError || error instanceof pg.DatabaseError;
}

/** Keeps only the code and constraint name. Use for errors known to come from the database driver. */
export function toDbError(error: unknown): DbError {
  if (error instanceof DbError) return error;
  const source = (error instanceof DrizzleQueryError ? error.cause : error) as
    | { code?: unknown; constraint?: unknown }
    | undefined;
  return new DbError({
    // The driver gives no code when a connection drops or a login cannot be attempted.
    code: typeof source?.code === "string" ? source.code : CONNECTION_EXCEPTION,
    ...(typeof source?.constraint === "string" && { constraint: source.constraint }),
  });
}
