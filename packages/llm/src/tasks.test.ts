import { markSanitized } from "@eei/core/internal";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { asLocal, type ResolvedModel } from "./locality.js";
import { analyzeEmail, draftReply, type PromptEmail, sortRawEmail, writeDigest } from "./tasks.js";
import { fakeModel } from "./testing.js";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};
function modelReturning(...answers: unknown[]) {
  const mock = new MockLanguageModelV4({
    doGenerate: answers.map((answer) => ({
      content: [{ type: "text" as const, text: JSON.stringify(answer) }],
      finishReason: { unified: "stop" as const, raw: "stop" },
      usage,
      warnings: [],
    })),
  });
  return { mock, model: { id: "deepseek:test", locality: "cloud", model: mock } as ResolvedModel };
}

const email = (text: string, o: Partial<PromptEmail> = {}): PromptEmail => ({
  from: { display: markSanitized("[PERSON_1] <[EMAIL_1]>"), domain: "example.com", internal: false },
  subject: markSanitized("Invoice"),
  text: markSanitized(text),
  receivedAt: new Date("2026-12-28T09:00:00Z"),
  fromOwner: false,
  ...o,
});
const insight = {
  category: "billing", priority: 2, summary: "An invoice is open.", actionItems: ["Pay it"],
  deadlines: [], needsReply: true, confidence: 0.9,
};

describe("model tasks", () => {
  it("analyzes the last email with the thread before it and reports usage", async () => {
    const { mock, model } = modelReturning(insight);
    const onUsage = vi.fn();
    const result = await analyzeEmail(model, email("please pay"), [email("earlier", { fromOwner: true })], { onUsage });
    expect(result).toEqual(insight);
    const prompt = JSON.stringify(mock.doGenerateCalls[0]!.prompt);
    expect(prompt.indexOf("earlier")).toBeLessThan(prompt.indexOf("please pay"));
    expect(prompt).toContain("the owner of the mailbox");
    expect(onUsage).toHaveBeenCalledWith({ inputTokens: 10, outputTokens: 5 });
  });

  it("counts the usage of a rejected answer too", async () => {
    const { model } = modelReturning({ ...insight, category: "nonsense" }, insight);
    const onUsage = vi.fn();
    await analyzeEmail(model, email("x"), [], { onUsage });
    expect(onUsage).toHaveBeenCalledTimes(2);
  });

  it("cuts very long mail", async () => {
    const { mock, model } = modelReturning(insight);
    await analyzeEmail(model, email("y".repeat(100_000)), []);
    expect(JSON.stringify(mock.doGenerateCalls[0]!.prompt).length).toBeLessThan(20_000);
  });

  it("returns the draft and the digest text", async () => {
    expect(await draftReply(modelReturning({ body: "Hello [PERSON_1]" }).model, email("hi"), [])).toBe("Hello [PERSON_1]");
    const note = { priority: 1, category: markSanitized("billing"), summary: markSanitized("Pay."), needsReply: true };
    const { mock, model } = modelReturning({ overview: "Paga oggi." });
    expect(await writeDigest(model, [note], "it")).toBe("Paga oggi.");
    expect(JSON.stringify(mock.doGenerateCalls[0]!.prompt)).toContain("Italian");
  });
});

describe("an org's own categories", () => {
  const categories = [{ id: "x_visits" as const, name: markSanitized("Site visits"), description: markSanitized("Technicians on the road") }];
  const choice = { category: "x_visits", priority: 2, needsReply: false, confidence: 1 };

  it("are offered to the model and accepted only if they exist", async () => {
    const model = fakeModel(() => ({ ...choice, summary: "s", actionItems: [], deadlines: [] }));
    expect(await analyzeEmail(model, email("x"), [], { categories })).toMatchObject({ category: "x_visits" });
    expect(model.prompts[0]).toContain("x_visits (Site visits: Technicians on the road)");
    await expect(analyzeEmail(model, email("x"), [])).rejects.toThrow(/structured output/);
  });

  it("also sort mail with personal data, on local models only and without any text in the answer", async () => {
    const model = fakeModel(() => ({ ...choice, summary: "Marco Rossi wrote" }), { locality: "local" });
    expect(asLocal(fakeModel(() => choice))).toBeNull();
    expect(await sortRawEmail(asLocal(model)!, { subject: "Hi", text: "Marco Rossi here" }, { categories })).toEqual(choice);
  });
});
