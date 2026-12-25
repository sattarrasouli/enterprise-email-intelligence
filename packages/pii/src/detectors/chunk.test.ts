import { describe, expect, it } from "vitest";
import { chunkText } from "./chunk.js";

function rebuild(chunks: { offset: number; text: string }[]): string {
  let out = "";
  for (const c of chunks) out = out.slice(0, c.offset) + c.text;
  return out;
}

describe("chunkText", () => {
  it("returns [] for empty text and one chunk for short text", () => {
    expect(chunkText("")).toEqual([]);
    expect(chunkText("hi")).toEqual([{ offset: 0, text: "hi" }]);
  });

  it("bounds chunk length and reproduces the original", () => {
    const text = "a ".repeat(5000);
    const chunks = chunkText(text);
    expect(chunks.every((c) => c.text.length <= 1500)).toBe(true);
    expect(rebuild(chunks)).toBe(text);
  });

  it("keeps PII at char 9000 fully inside some chunk", () => {
    const pii = "marco.rossi@example.com";
    const text = ("lorem ipsum dolor\n").repeat(600);
    const at = 9000;
    const full = text.slice(0, at) + pii + text.slice(at + pii.length);
    const ok = chunkText(full).some((c) => c.offset <= at && at + pii.length <= c.offset + c.text.length);
    expect(ok).toBe(true);
  });

  it("hard-splits when there is no whitespace and always progresses", () => {
    const text = "x".repeat(10000);
    const chunks = chunkText(text, 1500, 100);
    expect(chunks.every((c) => c.text.length <= 1500)).toBe(true);
    for (let i = 1; i < chunks.length; i++) expect(chunks[i]!.offset).toBeGreaterThan(chunks[i - 1]!.offset);
    expect(rebuild(chunks)).toBe(text);
  });

  it("progresses even when overlap >= maxChars", () => {
    const text = "ab cd ef gh ij kl mn";
    const chunks = chunkText(text, 5, 10);
    for (let i = 1; i < chunks.length; i++) expect(chunks[i]!.offset).toBeGreaterThan(chunks[i - 1]!.offset);
    expect(rebuild(chunks)).toBe(text);
  });
});
