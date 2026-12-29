import { createGmailClient, createGoogleWebAuth } from "@eei/connectors";
import { ConfigError } from "@eei/core";
import { checkDatabase, createDb, DbError } from "@eei/db";
import { pino } from "pino";
import { buildApp } from "./app.js";
import { type ApiConfig, loadApiConfig } from "./config.js";

const PROBLEMS = {
  not_migrated: "The database is not migrated. Run: pnpm db:migrate",
  not_owner: "DATABASE_URL must log in as the role that owns the tables, the one that ran the migrations.",
};

/** The message is fixed text, so it is safe to print. */
class StartError extends Error {}

/** Serves until stopped. Rejects with nothing left open. */
export async function startApi(
  config: ApiConfig,
  log: (fields: object) => void,
): Promise<{ url: string; stop(): Promise<void> }> {
  const db = createDb(config.databaseUrl);
  try {
    const state = await checkDatabase(db);
    if (state !== "ok") throw new StartError(PROBLEMS[state]);
    const app = await buildApp({
      db,
      config,
      google: createGoogleWebAuth({ ...config.google, redirectUri: `${config.webOrigin}/api/auth/callback` }),
      clientFor: (refreshToken) => createGmailClient({ ...config.google, refreshToken }),
      log,
    });
    const url = await app.listen({ host: config.host, port: config.port });
    return {
      url,
      async stop() {
        await app.close();
        await db.close();
      },
    };
  } catch (error) {
    await db.close();
    throw error;
  }
}

/** Unknown errors are not described: they may quote stored values or secrets. */
function describe(error: unknown): string {
  if (error instanceof StartError || error instanceof ConfigError) return error.message;
  if (error instanceof DbError) return `The database failed (${error.code}).`;
  if ((error as { code?: unknown } | null)?.code === "EADDRINUSE") return "API_PORT is already in use.";
  return "Unexpected failure (internal).";
}

async function run(): Promise<void> {
  const logger = pino({ base: null });
  process.on("uncaughtException", () => {
    logger.error({ outcome: "crashed" });
    process.exit(1);
  });
  try {
    const api = await startApi(loadApiConfig(process.env), (fields) => logger.info(fields));
    const stop = () => void api.stop().then(() => process.exit(0), () => process.exit(1));
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    logger.info({ outcome: "started" });
  } catch (error) {
    console.error(`error: ${describe(error)}`);
    process.exit(1);
  }
}

if (import.meta.main) await run();
