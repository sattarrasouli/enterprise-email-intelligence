import { describe, it, expect } from "vitest";
import { z } from "zod";
import { MockLanguageModelV4 } from "ai/test";
import { APICallError } from "ai";
import { markSanitized } from "@eei/core/internal";
import { generateLocal, generateSafe, StructuredOutputError } from "./structured.js";
import type { LocalModel, ResolvedModel } from "./locality.js";

const schema = z.object({ n: z.number() });
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const reply = (text: string) => ({
  content: [{ type: "text" as const, text }],
  finishReason: { unified: "stop" as const, raw: "stop" },
  usage,
  warnings: [],
});

function mock(...texts: string[]) {
  const m = new MockLanguageModelV4({ doGenerate: texts.map(reply) });
  return m;
}
const asLocal = (m: MockLanguageModelV4) =>
  ({ id: "ollama:test", locality: "local", model: m }) as unknown as LocalModel;
const asResolved = (m: MockLanguageModelV4) =>
  ({ id: "deepseek:test", locality: "cloud", model: m }) as ResolvedModel;

describe("structured generation", () => {
  it("returns parsed output on first success", async () => {
    const m = mock('{"n":1}');
    await expect(generateLocal(asLocal(m), schema, "sys", "hi")).resolves.toEqual({ n: 1 });
    expect(m.doGenerateCalls).toHaveLength(1);
  });

  it("puts the schema in the prompt and reads an answer in a code block", async () => {
    const m = mock('```json\n{"n":7}\n```');
    await expect(generateLocal(asLocal(m), schema, "sys", "hi")).resolves.toEqual({ n: 7 });
    const system = JSON.stringify(m.doGenerateCalls[0]!.prompt[0]);
    expect(system).toContain("sys");
    expect(system).toContain("properties");
  });

  it("retries once on invalid JSON then succeeds", async () => {
    const m = mock("{bad", '{"n":2}');
    await expect(generateLocal(asLocal(m), schema, "sys", "hi")).resolves.toEqual({ n: 2 });
    expect(m.doGenerateCalls).toHaveLength(2);
  });

  it("retries once on schema mismatch", async () => {
    const m = mock('{"n":"x"}', '{"n":3}');
    await expect(generateLocal(asLocal(m), schema, "sys", "hi")).resolves.toEqual({ n: 3 });
  });

  it("throws StructuredOutputError after two failures without leaking model output or prompt", async () => {
    const m = mock("{SECRET-OUTPUT", "{SECRET-OUTPUT");
    const err = await generateLocal(asLocal(m), schema, "sys", "PROMPT-PII").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StructuredOutputError);
    const msg = (err as Error).message;
    expect(msg).not.toContain("SECRET-OUTPUT");
    expect(msg).not.toContain("PROMPT-PII");
    expect(msg).toContain("ollama:test");
    expect(m.doGenerateCalls).toHaveLength(2);
  });

  it("does not retry network/API errors", async () => {
    const boom = new APICallError({ message: "down", url: "http://x", requestBodyValues: {}, isRetryable: false });
    const m = new MockLanguageModelV4({
      doGenerate: () => {
        throw boom;
      },
    });
    await expect(generateLocal(asLocal(m), schema, "s", "p")).rejects.toBe(boom);
    expect(m.doGenerateCalls).toHaveLength(1);
  });

  it("generateSafe accepts sanitized text", async () => {
    const m = mock('{"n":4}');
    await expect(generateSafe(asResolved(m), schema, "sys", markSanitized("clean"))).resolves.toEqual({ n: 4 });
  });
});
