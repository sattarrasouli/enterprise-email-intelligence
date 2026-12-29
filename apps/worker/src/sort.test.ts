import { getActionInput, listUnacted, withOrg } from "@eei/db";
import { skipDbTests } from "@eei/db/testing";
import { fakeModel } from "@eei/llm/testing";
import { OrgSettingsSchema } from "@eei/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { labelNames } from "./act.js";
import { applyChoices, type StageModels } from "./choices.js";
import { ingestMessage } from "./ingest.js";
import { createIngestFixture, gmailMessage, type IngestFixture, MARCO, PHONE } from "./ingest.test-util.js";
import { createSorter } from "./sort.js";

const ANSWER = { category: "billing", priority: 1, needsReply: true, confidence: 0.9, summary: `${MARCO.name} ${PHONE}` };

describe.skipIf(skipDbTests)("mail that cannot be sanitized", () => {
  let f: IngestFixture;
  const local = () => fakeModel(() => ANSWER, { id: "ollama:local", locality: "local" });
  const ingest = async (models: StageModels, labels = ["INBOX"]) => {
    f.deps.sanitizer = { sanitize: async () => ({ ok: false, reason: "tripwire", detail: "" }) };
    f.deps.sort = createSorter({ db: f.db, models, prices: {}, timeoutMs: 5000, defaultPhoneCountry: "IT" });
    await f.receive(gmailMessage("a1", { labels }));
    return ingestMessage(f.deps, { ...f.ref, messageId: "a1" }, { isLast: true });
  };

  beforeAll(async () => {
    f = await createIngestFixture();
  });
  afterAll(() => f?.drop());
  beforeEach(() => f.reset());

  it("is sorted by a local model, and nothing it says is stored", async () => {
    expect(await ingest({ analyze: local() })).toBe("needs_review");
    expect(await f.query("select * from insights")).toEqual([
      expect.objectContaining({ status: "sorted", category: "billing", priority: 1, needs_reply: true, summary: null, model: "ollama:local" }),
    ]);
    expect(await f.query("select task, outcome from model_runs")).toEqual([{ task: "analyze", outcome: "ok" }]);
    expect(JSON.stringify(await f.dumpAllTables())).not.toMatch(/Marco|1234 5678/);

    const input = await withOrg(f.db, f.ref.orgId, async (tx) => {
      expect(await listUnacted(tx, f.ref.mailboxId, 10)).toEqual(["a1"]);
      return getActionInput(tx, f.ref.mailboxId, "a1");
    });
    expect(labelNames(input!, OrgSettingsSchema.parse({}))).toEqual(["EEI/Needs review", "EEI/Billing", "EEI/Today", "EEI/Needs reply"]);
  });

  it("is never shown to a cloud model, and not read again if the owner sent it", async () => {
    const cloud = fakeModel(() => ANSWER);
    const own = local();
    expect(await ingest({ analyze: cloud })).toBe("needs_review");
    await f.reset();
    expect(await ingest({ analyze: own }, ["SENT"])).toBe("needs_review");
    expect([cloud.prompts, own.prompts, await f.query("select * from insights")]).toEqual([[], [], []]);
  });

  it("stays for review when the local model fails", async () => {
    const broken = fakeModel(() => { throw new Error("down: secret"); }, { locality: "local" });
    expect(await ingest({ analyze: broken })).toBe("needs_review");
    expect((await f.rows())[0]).toMatchObject({ status: "needs_review", review_reason: "tripwire" });
  });
});

describe("applyChoices", () => {
  const [a, b] = [fakeModel(() => ANSWER, { id: "ollama:a" }), fakeModel(() => ANSWER, { id: "ollama:b" })];
  const models = { analyze: a, choices: [a, b] };
  const choose = (settings: object) => applyChoices(OrgSettingsSchema.parse(settings), models, "IT");

  it("uses the org's model while the server offers it", () => {
    expect(choose({}).analyze).toBe(a);
    expect(choose({ models: { analyze: "ollama:b", draft: "ollama:b" } })).toMatchObject({ analyze: b, draft: b });
    expect(choose({ models: { analyze: "ollama:gone" } }).analyze).toBe(a);
  });

  it("removes contact data from category texts, which go to the model", () => {
    const [category] = choose({ categories: [{ id: "x_v", name: "Visits", description: `call ${PHONE}` }] }).categories;
    expect(category!.description).toBe("call [removed]");
  });
});
