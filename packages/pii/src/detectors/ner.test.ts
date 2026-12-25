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
});
