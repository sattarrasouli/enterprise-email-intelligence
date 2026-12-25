import { describe, it, expect } from "vitest";
import { loadConfig } from "@eei/core";
import { createRegistry } from "./registry.js";
import { LocalityError } from "./locality.js";

const key = Buffer.alloc(32, 7).toString("base64");
function cfg(env: Record<string, string> = {}) {
  return loadConfig({
    LLM_SANITIZE: "ollama:llama3.2:3b",
    VAULT_MASTER_KEY: key,
    DEEPSEEK_API_KEY: "sk-test",
    ...env,
  });
}

describe("registry locality", () => {
  it("rejects a cloud sanitize model", () => {
    const r = createRegistry(cfg({ LLM_SANITIZE: "deepseek:deepseek-flash" }));
    expect(() => r.assertSanitizeIsLocal()).toThrow(LocalityError);
  });
  it("accepts a local sanitize model", () => {
    expect(() => createRegistry(cfg()).assertSanitizeIsLocal()).not.toThrow();
  });
  it("ollama at a remote URL is cloud", () => {
    const r = createRegistry(cfg({ OLLAMA_BASE_URL: "https://api.ollama.com" }));
    expect(r.resolve("ollama:llama3.2:3b").locality).toBe("cloud");
    expect(() => r.resolveLocal("ollama:llama3.2:3b")).toThrow(LocalityError);
  });
  it("ollama at a local URL resolves local", () => {
    const m = createRegistry(cfg()).resolveLocal("ollama:llama3.2:3b");
    expect(m.locality).toBe("local");
    expect(m.id).toBe("ollama:llama3.2:3b");
  });
  it("deepseek is always cloud", () => {
    const r = createRegistry(cfg());
    expect(r.resolve("deepseek:deepseek-flash").locality).toBe("cloud");
    expect(() => r.resolveLocal("deepseek:deepseek-flash")).toThrow(/deepseek:deepseek-flash is a cloud model/);
  });
  it("compat uses declared locality", () => {
    const compat = JSON.stringify([
      { name: "vllm", baseURL: "http://vllm:8000/v1", locality: "local" },
      { name: "remote", baseURL: "https://x.example/v1", apiKeyEnv: "EEI_TEST_KEY", locality: "cloud" },
    ]);
    const r = createRegistry(cfg({ COMPAT_PROVIDERS: compat }));
    expect(r.resolveLocal("compat:vllm:qwen-7b").locality).toBe("local");
    expect(() => r.resolveLocal("compat:remote:m")).toThrow(LocalityError);
    expect(r.resolve("compat:remote:m").locality).toBe("cloud");
  });
  it("unknown compat provider and missing deepseek key throw", () => {
    expect(() => createRegistry(cfg()).resolve("compat:nope:m")).toThrow(/nope/);
    const c = loadConfig({ LLM_SANITIZE: "ollama:a", VAULT_MASTER_KEY: key });
    expect(() => createRegistry(c).resolve("deepseek:x")).toThrow(/DEEPSEEK_API_KEY/);
  });
  it("reads compat apiKeyEnv at registry creation, not import", () => {
    const compat = JSON.stringify([
      { name: "r", baseURL: "https://x.example/v1", apiKeyEnv: "EEI_TEST_KEY", locality: "cloud" },
    ]);
    process.env["EEI_TEST_KEY"] = "k";
    try {
      expect(() => createRegistry(cfg({ COMPAT_PROVIDERS: compat })).resolve("compat:r:m")).not.toThrow();
    } finally {
      delete process.env["EEI_TEST_KEY"];
    }
  });
});
