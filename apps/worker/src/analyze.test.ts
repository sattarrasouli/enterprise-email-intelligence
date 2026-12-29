import { skipDbTests } from "@eei/db/testing";
import { listUnanalyzed, retryUnanswered, withOrg } from "@eei/db";
import { APICallError, fakeModel } from "@eei/llm/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type AnalyzeDeps, analyzeMessage, MAX_REFUSED_RUNS, queueUnanalyzed } from "./analyze.js";
import { ingestMessage } from "./ingest.js";
import { createIngestFixture, gmailMessage, IBAN, type IngestFixture, MARCO, PHONE } from "./ingest.test-util.js";

const ANSWER = {
  category: "billing", priority: 2, summary: "[PERSON_1] sent an invoice. Call +39 02 9999 8888.",
  actionItems: ["Pay [IBAN_1]"], deadlines: [{ what: "payment", when: "Friday" }], needsReply: true, confidence: 0.8,
};

describe.skipIf(skipDbTests)("analyzeMessage", () => {
  let f: IngestFixture;
  let deps: AnalyzeDeps;
  const answer = vi.fn<(prompt: string) => unknown>();
  let model: ReturnType<typeof fakeModel>;

  const job = (messageId: string) => ({ ...f.ref, messageId });
  const query = (sql: string) => f.query(sql);
  async function store(id: string, o: Parameters<typeof gmailMessage>[1] = {}) {
    await f.receive(gmailMessage(id, o));
    await ingestMessage(f.deps, job(id), { isLast: true });
  }

  beforeAll(async () => {
    f = await createIngestFixture();
  });
  afterAll(() => f?.drop());
  beforeEach(async () => {
    await f.reset();
    answer.mockImplementation(() => ANSWER);
    model = fakeModel(answer);
    deps = { db: f.db, model, prices: { "deepseek:fake": { input: 1, output: 2 } }, timeoutMs: 5000, defaultPhoneCountry: "IT" };
  });

  it("stores the checked answer, its cost, and asks only once", async () => {
    await store("a1");
    expect(await analyzeMessage(deps, job("a1"))).toBe("analyzed");
    expect(await analyzeMessage(deps, job("a1"))).toBe("skipped");
    expect(await query("select * from insights")).toEqual([
      expect.objectContaining({
        status: "ok", category: "billing", priority: 2, needs_reply: true,
        summary: "[PERSON_1] sent an invoice. Call [removed].", action_items: ["Pay [IBAN_1]"],
      }),
    ]);
    const [run] = await query("select * from model_runs");
    expect(run).toMatchObject({ task: "analyze", outcome: "ok", input_tokens: 1000, output_tokens: 100 });
    expect(run!.cost_usd).toBeCloseTo(0.0012);
  });

  it("never shows the model a real value", async () => {
    await store("a1");
    await store("a2");
    await analyzeMessage(deps, job("a2"));
    expect(model.prompts[0]).toContain("[PERSON_1]");
    for (const secret of [MARCO.name, MARCO.email, PHONE, IBAN]) expect(model.prompts[0]).not.toContain(secret);
  });

  it("skips mail the owner sent and mail that could not be sanitized", async () => {
    await store("sent", { labels: ["SENT"] });
    f.deps.sanitizer = { sanitize: async () => ({ ok: false, reason: "tripwire", detail: "" }) };
    await store("bad");
    for (const id of ["sent", "bad", "gone"]) expect(await analyzeMessage(deps, job(id))).toBe("skipped");
    expect(await withOrg(f.db, f.ref.orgId, (tx) => listUnanalyzed(tx, f.ref.mailboxId, 10))).toEqual([]);
  });

  it("gives up on invalid answers, until asked to retry", async () => {
    await store("a1");
    answer.mockReturnValue({ nonsense: true });
    expect(await analyzeMessage(deps, job("a1"))).toBe("needs_review");
    expect(await query("select status, summary from insights")).toEqual([{ status: "needs_review", summary: null }]);
    expect(await withOrg(f.db, f.ref.orgId, (tx) => retryUnanswered(tx))).toBe(1);
    answer.mockReturnValue(ANSWER);
    expect(await analyzeMessage(deps, job("a1"))).toBe("analyzed");
  });

  it("never gives up while the provider is down, and does not repeat its error", async () => {
    await store("a1");
    answer.mockImplementation(() => {
      throw new Error("down: secret prompt");
    });
    for (let i = 0; i < MAX_REFUSED_RUNS + 2; i++) {
      const error = await analyzeMessage(deps, job("a1")).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: "llm_failed", message: "llm_failed" });
    }
    const enqueue = vi.fn(async () => {});
    await queueUnanalyzed(f.db, enqueue, f.ref);
    expect(enqueue).toHaveBeenCalledWith([job("a1")]);
  });

  it("gives up on a message the provider keeps refusing", async () => {
    await store("a1");
    answer.mockImplementation(() => {
      throw new APICallError({ message: "no", url: "http://x", requestBodyValues: {}, statusCode: 400 });
    });
    for (let i = 1; i < MAX_REFUSED_RUNS; i++) {
      await expect(analyzeMessage(deps, job("a1"))).rejects.toMatchObject({ code: "llm_refused" });
    }
    expect(await analyzeMessage(deps, job("a1"))).toBe("needs_review");
  });
});
