import { describe, expect, it } from "vitest";
import { chunkText, fitChunkToTokens } from "./chunk.js";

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

  it("keeps a spaced multi-word PII whole in some chunk across a boundary", () => {
    const pii = "Giulia Maria Bianchi";
    const words = "lorem ipsum dolor sit amet ";
    // pad so the first chunk boundary (last space before 1500) falls inside the PII
    let head = words.repeat(60).slice(0, 1490);
    head = head.slice(0, head.lastIndexOf(" ") + 1);
    while (head.length < 1490) head += "x";
    const text = head + pii + " " + words.repeat(10);
    const at = text.indexOf(pii);
    expect(at).toBeLessThan(1500);
    expect(at + pii.length).toBeGreaterThan(1500);
    const chunks = chunkText(text);
    expect(chunks.some((c) => c.text.includes(pii))).toBe(true);
    expect(chunks[0]!.text.includes(pii)).toBe(false);
    expect(chunkText(text, 1500, 0).some((c) => c.text.includes(pii))).toBe(false);
  });
});

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;
const splitsPair = (text: string, i: number) => i > 0 && i < text.length && isHigh(text.charCodeAt(i - 1)) && isLow(text.charCodeAt(i));

describe("chunkText boundaries", () => {
  it("starts overlap chunks at a word boundary when one is near", () => {
    const text = "alpha beta gamma delta epsilon ".repeat(200);
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks.slice(1)) expect(/\s/.test(text[c.offset - 1]!)).toBe(true);
    expect(rebuild(chunks)).toBe(text);
  });

  it("never splits a surrogate pair", () => {
    const text = "\u{1F600}".repeat(3000);
    for (const [max, overlap] of [[1500, 100], [1501, 101], [7, 3], [1, 0]] as const) {
      const chunks = chunkText(text, max, overlap);
      for (const c of chunks) {
        expect(splitsPair(text, c.offset)).toBe(false);
        expect(splitsPair(text, c.offset + c.text.length)).toBe(false);
      }
      expect(rebuild(chunks)).toBe(text);
    }
  });
});

describe("fitChunkToTokens", () => {
  const byChars = async (t: string) => t.length + 2; // 1 token per char plus [CLS]/[SEP]

  it("returns the chunk unchanged when it fits", async () => {
    const chunk = { offset: 7, text: "short text" };
    expect(await fitChunkToTokens(chunk, byChars, 510)).toEqual([chunk]);
  });

  it("re-splits at whitespace until every piece fits, keeping offsets and coverage", async () => {
    const base = "x".repeat(40);
    const words = "lorem ipsum dolor sit amet ".repeat(60).slice(0, 1450);
    const original = base + words + "Giulia Bianchi " + words;
    const chunk = { offset: 40, text: original.slice(40) };
    const pieces = await fitChunkToTokens(chunk, byChars, 510);
    expect(pieces.length).toBeGreaterThan(1);
    for (const p of pieces) {
      expect(await byChars(p.text)).toBeLessThanOrEqual(510);
      expect(original.slice(p.offset, p.offset + p.text.length)).toBe(p.text);
    }
    expect(pieces[0]!.offset).toBe(40);
    const last = pieces[pieces.length - 1]!;
    expect(last.offset + last.text.length).toBe(original.length);
    for (let i = 1; i < pieces.length; i++) {
      const prev = pieces[i - 1]!;
      expect(pieces[i]!.offset).toBeLessThanOrEqual(prev.offset + prev.text.length);
      expect(pieces[i]!.offset).toBeGreaterThan(prev.offset);
    }
    expect(pieces.some((p) => p.text.includes("Giulia Bianchi"))).toBe(true);
  });

  it("does not split a surrogate pair when there is no whitespace", async () => {
    const text = "\u{1F600}".repeat(600);
    const pieces = await fitChunkToTokens({ offset: 0, text }, byChars, 510);
    for (const p of pieces) {
      expect(splitsPair(text, p.offset)).toBe(false);
      expect(splitsPair(text, p.offset + p.text.length)).toBe(false);
    }
  });

  it("throws without echoing text when a piece can never fit", async () => {
    const err = await fitChunkToTokens({ offset: 0, text: "secret Rossi" }, async () => 9999, 510).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain("secret");
    expect((err as Error).message).not.toContain("Rossi");
  });
});
