import { describe, it, expect } from "vitest";
import { loadConfig, ConfigError } from "./config.js";

const key32 = Buffer.alloc(32, 7).toString("base64");
const base = { LLM_SANITIZE: "ollama:llama3.2:3b", VAULT_MASTER_KEY: key32 };

describe("loadConfig", () => {
  it("parses a valid env and applies defaults", () => {
    const c = loadConfig(base);
    expect(c.llm).toEqual({ sanitize: "ollama:llama3.2:3b", choices: [], prices: {}, timeoutMs: 120_000 });
    expect(c.ollama.baseURL).toBe("http://localhost:11434");
    expect(c.compat).toEqual([]);
    expect(c.vault.masterKey.length).toBe(32);
    expect(c.pii).toEqual({
      level: "standard",
      detectorTimeoutMs: 20000,
      defaultPhoneCountry: "IT",
      orgDomains: [],
      allowlist: [],
    });
  });

  it("throws ConfigError naming a missing LLM_SANITIZE", () => {
    expect(() => loadConfig({ VAULT_MASTER_KEY: key32 })).toThrow(ConfigError);
    expect(() => loadConfig({ VAULT_MASTER_KEY: key32 })).toThrow(/LLM_SANITIZE/);
  });

  it("rejects a 16-byte VAULT_MASTER_KEY", () => {
    const k = Buffer.alloc(16, 1).toString("base64");
    expect(() => loadConfig({ ...base, VAULT_MASTER_KEY: k })).toThrow(/VAULT_MASTER_KEY/);
  });

  it("requires DEEPSEEK_API_KEY when a task uses deepseek", () => {
    const env = { ...base, LLM_ANALYZE: "deepseek:deepseek-flash" };
    expect(() => loadConfig(env)).toThrow(/DEEPSEEK_API_KEY/);
    const c = loadConfig({ ...env, DEEPSEEK_API_KEY: "k" });
    expect(c.deepseek?.apiKey).toBe("k");
  });

  it("checks LLM_CHOICES like the other models", () => {
    const env = { ...base, LLM_ANALYZE: "ollama:a", LLM_CHOICES: "ollama:a, ollama:b" };
    expect(loadConfig(env).llm.choices).toEqual(["ollama:a", "ollama:b"]);
    expect(() => loadConfig({ ...env, LLM_CHOICES: "gpt" })).toThrow(/LLM_CHOICES/);
    expect(() => loadConfig({ ...env, LLM_CHOICES: "deepseek:x" })).toThrow(/DEEPSEEK_API_KEY/);
    expect(() => loadConfig({ ...env, LLM_ANALYZE: "" })).toThrow(/LLM_ANALYZE/);
  });

  it("normalizes ORG_DOMAINS and PII_ALLOWLIST", () => {
    const c = loadConfig({ ...base, ORG_DOMAINS: " Acme.com ,x.it", PII_ALLOWLIST: "a, b,," });
    expect(c.pii.orgDomains).toEqual(["acme.com", "x.it"]);
    expect(c.pii.allowlist).toEqual(["a", "b"]);
  });

  it("rejects bad provider prefixes", () => {
    expect(() => loadConfig({ ...base, LLM_DRAFT: "openai:gpt" })).toThrow(/LLM_DRAFT/);
    expect(() => loadConfig({ ...base, LLM_DRAFT: "nocolon" })).toThrow(/LLM_DRAFT/);
  });

  it("parses COMPAT_PROVIDERS and rejects invalid JSON", () => {
    const entry = { name: "x", baseURL: "http://h/v1", locality: "local" };
    const c = loadConfig({ ...base, COMPAT_PROVIDERS: JSON.stringify([entry]) });
    expect(c.compat).toEqual([entry]);
    expect(() => loadConfig({ ...base, COMPAT_PROVIDERS: "{nope" })).toThrow(/COMPAT_PROVIDERS/);
    expect(() =>
      loadConfig({ ...base, COMPAT_PROVIDERS: JSON.stringify([{ ...entry, locality: "moon" }]) }),
    ).toThrow(/COMPAT_PROVIDERS/);
  });

  it("lists every invalid key and never leaks values", () => {
    try {
      loadConfig({ VAULT_MASTER_KEY: "secret-garbage", PII_LEVEL: "loose" });
      expect.unreachable();
    } catch (e) {
      const m = (e as Error).message;
      expect(e).toBeInstanceOf(ConfigError);
      for (const k of ["LLM_SANITIZE", "VAULT_MASTER_KEY", "PII_LEVEL"]) expect(m).toContain(k);
      expect(m).not.toContain("secret-garbage");
      expect(m).not.toContain("loose");
    }
  });
});
