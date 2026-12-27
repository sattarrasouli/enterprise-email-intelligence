import type { AppConfig } from "@eei/core";
import { createDeepSeek } from "@ai-sdk/deepseek";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createOllama } from "ollama-ai-provider-v2";
import { isLocalURL, parseModelId, type ParsedModelId } from "./model-id.js";
import { LocalityError, type Locality, type LocalModel, type ResolvedModel } from "./locality.js";

export interface ModelRegistry {
  resolve(id: string): ResolvedModel;
  resolveLocal(id: string): LocalModel;
  assertSanitizeIsLocal(): void;
}

export function createRegistry(config: AppConfig): ModelRegistry {
  // They would go to the console, past the worker's logger, once per request.
  globalThis.AI_SDK_LOG_WARNINGS = false;
  // Read at registry creation, never at import time.
  const compatKeys = new Map(
    config.compat.map((c) => [c.name, c.apiKeyEnv ? process.env[c.apiKeyEnv] : undefined]),
  );

  function compatProvider(name: string) {
    const c = config.compat.find((p) => p.name === name);
    if (!c) throw new Error(`Unknown compat provider: ${name}`);
    return c;
  }

  function localityOf(p: ParsedModelId): Locality {
    if (p.provider === "deepseek") return "cloud";
    if (p.provider === "ollama") return isLocalURL(config.ollama.baseURL) ? "local" : "cloud";
    return compatProvider(p.name ?? "").locality;
  }

  function build(p: ParsedModelId): ResolvedModel["model"] {
    if (p.provider === "deepseek") {
      if (!config.deepseek) throw new Error("DEEPSEEK_API_KEY is not configured");
      return createDeepSeek({ apiKey: config.deepseek.apiKey })(p.model);
    }
    if (p.provider === "ollama") {
      const base = config.ollama.baseURL.replace(/\/+$/, "");
      return createOllama({ baseURL: `${base}/api` })(p.model);
    }
    const c = compatProvider(p.name ?? "");
    const apiKey = compatKeys.get(c.name);
    return createOpenAICompatible({
      name: c.name,
      baseURL: c.baseURL,
      ...(apiKey ? { apiKey } : {}),
    })(p.model);
  }

  function resolve(id: string): ResolvedModel {
    const parsed = parseModelId(id);
    const locality = localityOf(parsed);
    return { id, locality, model: build(parsed) };
  }

  return {
    resolve,
    resolveLocal(id) {
      const parsed = parseModelId(id);
      if (localityOf(parsed) !== "local") throw new LocalityError(`${id} is a cloud model`);
      return { id, locality: "local", model: build(parsed) } as LocalModel;
    },
    assertSanitizeIsLocal() {
      const id = config.llm.sanitize;
      if (localityOf(parseModelId(id)) !== "local") {
        throw new LocalityError(`LLM_SANITIZE (${id}) must resolve to a local model`);
      }
    },
  };
}
