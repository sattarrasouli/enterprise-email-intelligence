import { describe, expect, it, vi } from "vitest";
import { createNerDetector } from "./ner.js";
import type { NerToken } from "./align.js";

const rossi: NerToken[] = [{ entity: "B-PER", word: "Rossi", score: 0.99 }];

describe("createNerDetector", () => {
  it("shifts chunk offsets to absolute positions", async () => {
    const text = "x ".repeat(1750) + "Rossi" + " y".repeat(247) + "y";
    expect(text.length).toBe(4000);
    const classify = vi.fn(async (t: string) => (t.includes("Rossi") ? rossi : []));
    const dets = await createNerDetector({ classify }).detect(text, new AbortController().signal);
    expect(dets).toEqual([{ start: 3500, end: 3505, type: "PERSON", source: "ner", score: 0.99 }]);
    expect(classify.mock.calls.length).toBeGreaterThan(1);
  });

  it("removes exact duplicates from overlapping chunks", async () => {
    const text = "a".repeat(1450) + " Rossi " + "b".repeat(1450);
    const dets = await createNerDetector({ classify: async (t) => (t.includes("Rossi") ? rossi : []) }).detect(
      text,
      new AbortController().signal,
    );
    expect(dets).toHaveLength(1);
  });

  it("rejects with AbortError when already aborted", async () => {
    const c = new AbortController();
    c.abort();
    await expect(createNerDetector({ classify: async () => [] }).detect("Rossi", c.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("stops between chunks when aborted mid-run", async () => {
    const c = new AbortController();
    const classify = vi.fn(async () => {
      c.abort();
      return [];
    });
    await expect(createNerDetector({ classify }).detect("z".repeat(4000), c.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(classify).toHaveBeenCalledTimes(1);
  });

  it("does not include input text in error messages", async () => {
    const classify = async () => {
      throw new Error("boom");
    };
    const err = await createNerDetector({ classify })
      .detect("secret Rossi text", new AbortController().signal)
      .catch((e: Error) => e);
    expect((err as Error).message).not.toContain("secret");
  });

  it("re-splits chunks over the token limit so a late name is still classified", async () => {
    const row = "ref;+39 333 123 4567;IT60X0542811101000000123456;2024-03-01;12,50\n";
    const text = row.repeat(19) + "Contact: Rossi\n";
    const countTokens = async (t: string) => Math.ceil(t.length * 0.7) + 2; // dense text: ~0.7 tokens/char
    const seen: number[] = [];
    const classify = vi.fn(async (t: string) => {
      seen.push(await countTokens(t));
      return t.includes("Rossi") ? rossi : [];
    });
    const dets = await createNerDetector({ classify, countTokens }).detect(text, new AbortController().signal);
    expect(Math.max(...seen)).toBeLessThanOrEqual(510);
    expect(classify.mock.calls.length).toBeGreaterThan(1);
    const at = text.indexOf("Rossi");
    expect(dets).toEqual([{ start: at, end: at + 5, type: "PERSON", source: "ner", score: 0.99 }]);
  });

  it("fails when a chunk cannot fit the token limit", async () => {
    const classify = vi.fn(async () => []);
    const err = await createNerDetector({ classify, countTokens: async () => 10_000 })
      .detect("secret Rossi text", new AbortController().signal)
      .catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain("secret");
    expect(classify).not.toHaveBeenCalled();
  });
});
