import { randomBytes } from "node:crypto";
import { getDataKey, loadTokensOfMessage, rotateMasterKey, withOrg } from "@eei/db";
import { skipDbTests } from "@eei/db/testing";
import { VaultError } from "@eei/pii";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ingestMessage } from "./ingest.js";
import { createIngestFixture, gmailMessage, type IngestFixture } from "./ingest.test-util.js";
import { runRetention } from "./retention.js";

describe.skipIf(skipDbTests)("the vault over time", () => {
  let f: IngestFixture;
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const store = async (id: string, name: string) => {
    await f.receive(gmailMessage(id, { from: { name, email: `${id}@b.example` } }));
    await ingestMessage(f.deps, { ...f.ref, messageId: id }, { isLast: true });
  };
  const personOf = async (providerId: string) => {
    const [row] = (await f.query("select id, provider_message_id from messages")).filter((r) => r.provider_message_id === providerId);
    const tokens = await withOrg(f.db, f.ref.orgId, async (tx) =>
      loadTokensOfMessage(tx, row!.id as string, await getDataKey(tx, f.masterKey)),
    );
    return tokens.entries().find((e) => e.token === "[PERSON_1]")?.value;
  };

  beforeAll(async () => {
    f = await createIngestFixture();
  });
  afterAll(() => f?.drop());
  beforeEach(() => f.reset());

  it("deletes real values after the set time, and never shows a later person in older mail", async () => {
    await store("old", "Marco Rossi");
    await runRetention(f.db, logger);
    expect(await personOf("old")).toBe("Marco Rossi");

    await f.ageVault(31);
    await runRetention(f.db, logger);
    expect(logger.info).toHaveBeenCalledWith({ job: "retention", orgId: f.ref.orgId, outcome: "expired", count: 1 });
    expect(await personOf("old")).toBeUndefined();

    await store("new", "Giulia Verdi");
    expect(await personOf("new")).toBe("Giulia Verdi");
    expect(await personOf("old")).toBeUndefined();
  });

  it("changes the master key without touching the data", async () => {
    await store("a1", "Marco Rossi");
    const newKey = randomBytes(32);
    await expect(rotateMasterKey(f.db, randomBytes(32), newKey)).rejects.toBeInstanceOf(VaultError);
    expect(await personOf("a1")).toBe("Marco Rossi");
    // Other tests' orgs have the same master key.
    await rotateMasterKey(f.db, f.masterKey, newKey);
    await expect(personOf("a1")).rejects.toBeInstanceOf(VaultError);
    expect(await withOrg(f.db, f.ref.orgId, (tx) => getDataKey(tx, newKey))).toHaveLength(32);
  });
});
