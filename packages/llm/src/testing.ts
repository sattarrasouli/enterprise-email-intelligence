import { MockLanguageModelV4 } from "ai/test";
import type { Locality, ResolvedModel } from "./locality.js";

/** A model that calls `answer` for every request. Return the object it should answer with, or throw. */
export function fakeModel(
  answer: (prompt: string) => unknown,
  o: { id?: string; locality?: Locality } = {},
): ResolvedModel & { readonly prompts: string[] } {
  const prompts: string[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      const prompt = options.prompt.map((m) => (typeof m.content === "string" ? m.content : m.content.map((c) => ("text" in c ? c.text : "")).join(""))).join("\n");
      prompts.push(prompt);
      return {
        content: [{ type: "text", text: JSON.stringify(answer(prompt)) }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 1000, noCache: 1000, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 100, text: 100, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });
  return { id: o.id ?? "deepseek:fake", locality: o.locality ?? "cloud", model, prompts };
}

/** The provider's error for a request it refuses. */
export { APICallError } from "ai";
