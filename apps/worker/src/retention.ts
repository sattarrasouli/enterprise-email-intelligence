import { type Db, expireTokens, getOrgSettings, listOrgIds, withOrg } from "@eei/db";
import type { Logger } from "./log.js";
import { toSafeError } from "./safe-error.js";

const INTERVAL_MS = 3_600_000;

/** Deletes the real values each org no longer wants to keep. */
export async function runRetention(db: Db, logger: Logger): Promise<void> {
  for (const orgId of await listOrgIds(db)) {
    const count = await withOrg(db, orgId, async (tx) => expireTokens(tx, (await getOrgSettings(tx)).vaultRetentionDays));
    if (count > 0) logger.info({ job: "retention", orgId, outcome: "expired", count });
  }
}

/** Now and every hour. A failed run is made up for by the next one. */
export function startRetention(db: Db, logger: Logger): { stop(): Promise<void> } {
  let running: Promise<void> = Promise.resolve();
  const run = () => {
    running = runRetention(db, logger).catch((error: unknown) =>
      logger.error({ job: "retention", outcome: "failed", code: toSafeError(error).code }),
    );
  };
  run();
  const timer = setInterval(run, INTERVAL_MS);
  return {
    async stop() {
      clearInterval(timer);
      await running;
    },
  };
}
