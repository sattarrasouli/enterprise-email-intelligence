import { describe, expect, it } from "vitest";
import { loadConfig } from "@eei/core";
import { createRegistry } from "@eei/llm";
import { createContextualDetector } from "./contextual.js";

describe.skipIf(process.env.RUN_OLLAMA_TESTS !== "1")("contextual detector (Ollama)", () => {
  it("finds quasi-identifiers and special-category data", async () => {
    const id = process.env.LLM_SANITIZE ?? "ollama:llama3.2:3b";
    const registry = createRegistry(loadConfig({ LLM_SANITIZE: id, ...process.env }));
    const detector = createContextualDetector(registry.resolveLocal(id));
    const text = "Ciao, ho 47 anni e vivo a Roma. Soffro di diabete.";
    const dets = await detector.detect(text, new AbortController().signal);
    const types = dets.map((d) => d.type);
    expect(types).toContain("HEALTH");
    expect(types.some((t) => t === "AGE" || t === "LOCATION")).toBe(true);
  }, 300_000);
});
