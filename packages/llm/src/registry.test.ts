import { describe, it, expect } from "vitest";
import { loadConfig } from "@eei/core";
import { createRegistry } from "./registry.js";

describe("createRegistry", () => {
  it("builds distinct model objects per id", () => {
    const c = loadConfig({
      LLM_SANITIZE: "ollama:llama3.2:3b",
      VAULT_MASTER_KEY: Buffer.alloc(32, 1).toString("base64"),
      DEEPSEEK_API_KEY: "sk-test",
    });
    const r = createRegistry(c);
    const a = r.resolve("ollama:llama3.2:3b");
    const b = r.resolve("deepseek:deepseek-flash");
    expect(a.id).toBe("ollama:llama3.2:3b");
    expect(b.id).toBe("deepseek:deepseek-flash");
    expect(typeof a.model).toBe("object");
  });
  it("rejects malformed ids", () => {
    const c = loadConfig({
      LLM_SANITIZE: "ollama:a",
      VAULT_MASTER_KEY: Buffer.alloc(32, 1).toString("base64"),
    });
    expect(() => createRegistry(c).resolve("gpt")).toThrow();
  });
});
