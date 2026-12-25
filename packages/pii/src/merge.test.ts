import { describe, expect, it } from "vitest";
import type { Detection } from "@eei/core";
import { mergeDetections } from "./merge.js";

const d = (start: number, end: number, type: Detection["type"], source: Detection["source"]): Detection => ({
  start, end, type, source, score: 1,
});

describe("mergeDetections", () => {
  it("keeps the longer span on overlap", () => {
    expect(mergeDetections([d(0, 11, "PERSON", "llm"), d(0, 5, "PERSON", "ner")])).toEqual([d(0, 11, "PERSON", "llm")]);
  });
  it("prefers pattern over ner on the same span", () => {
    const out = mergeDetections([d(0, 6, "PERSON", "ner"), d(0, 6, "EMAIL", "pattern")]);
    expect(out.map((x) => x.type)).toEqual(["EMAIL"]);
  });
  it("prefers special over direct over quasi on equal length", () => {
    expect(mergeDetections([d(0, 5, "AGE", "ner"), d(0, 5, "PERSON", "llm")])[0]?.type).toBe("PERSON");
    expect(mergeDetections([d(0, 5, "PERSON", "pattern"), d(0, 5, "HEALTH", "llm")])[0]?.type).toBe("HEALTH");
  });
  it("breaks source ties pattern, header, ner, llm", () => {
    expect(mergeDetections([d(0, 5, "PERSON", "llm"), d(0, 5, "PERSON", "header")])[0]?.source).toBe("header");
    expect(mergeDetections([d(0, 5, "PERSON", "llm"), d(0, 5, "PERSON", "ner")])[0]?.source).toBe("ner");
  });
  it("drops ORG and sorts non-overlapping output by start", () => {
    const out = mergeDetections([d(20, 25, "PERSON", "ner"), d(0, 5, "ORG", "ner"), d(5, 10, "EMAIL", "pattern")]);
    expect(out.map((x) => [x.start, x.type])).toEqual([[5, "EMAIL"], [20, "PERSON"]]);
  });
  it("drops partial overlaps against the winner only", () => {
    const out = mergeDetections([d(0, 10, "PERSON", "ner"), d(8, 12, "LOCATION", "ner"), d(12, 15, "AGE", "ner")]);
    expect(out.map((x) => x.type)).toEqual(["PERSON", "AGE"]);
  });
  it("does not mutate input", () => {
    const input = [d(5, 9, "PERSON", "ner"), d(0, 3, "PERSON", "ner")];
    mergeDetections(input);
    expect(input[0]?.start).toBe(5);
  });
});
