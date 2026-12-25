import { describe, it, expect } from "vitest";
import { parseModelId, isLocalURL } from "./model-id.js";

describe("parseModelId", () => {
  it("splits on the first colon only", () => {
    expect(parseModelId("ollama:llama3.2:3b")).toEqual({ provider: "ollama", model: "llama3.2:3b" });
    expect(parseModelId("deepseek:deepseek-flash")).toEqual({ provider: "deepseek", model: "deepseek-flash" });
  });
  it("splits compat on the second colon too", () => {
    expect(parseModelId("compat:vllm:qwen-7b")).toEqual({ provider: "compat", name: "vllm", model: "qwen-7b" });
    expect(parseModelId("compat:vllm:org/m:7b")).toEqual({ provider: "compat", name: "vllm", model: "org/m:7b" });
  });
  it.each(["gpt", "openai:gpt-4", "ollama:", ":x", "compat:vllm", "compat::m", "compat:vllm:", ""])(
    "rejects %j",
    (id) => {
      expect(() => parseModelId(id)).toThrow();
    },
  );
});

describe("isLocalURL", () => {
  it.each([
    "http://localhost:11434",
    "http://127.0.0.1:11434",
    "http://127.5.5.5",
    "http://[::1]:11434",
    "http://ollama:11434",
    "http://10.1.2.3",
    "http://172.16.0.1",
    "http://172.31.255.255",
    "http://192.168.1.10:8000",
    "http://[fd12:3456::1]",
    "http://[fc00::1]",
  ])("local: %s", (u) => expect(isLocalURL(u)).toBe(true));

  it.each([
    "https://api.ollama.com",
    "http://8.8.8.8",
    "http://172.15.0.1",
    "http://172.32.0.1",
    "http://10.evil.com",
    "http://192.169.1.1",
    "http://[2001:db8::1]",
    "not a url",
    "",
  ])("not local: %s", (u) => expect(isLocalURL(u)).toBe(false));
});
