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
  it("merges a chain of overlaps into one span typed by the winner", () => {
    const out = mergeDetections([d(0, 10, "PERSON", "ner"), d(8, 12, "LOCATION", "ner"), d(11, 15, "AGE", "ner")]);
    expect(out).toEqual([d(0, 15, "PERSON", "ner")]);
  });
  it("keeps touching but non-overlapping spans apart", () => {
    const out = mergeDetections([d(0, 10, "PERSON", "ner"), d(10, 14, "AGE", "ner")]);
    expect(out.map((x) => [x.start, x.end, x.type])).toEqual([[0, 10, "PERSON"], [10, 14, "AGE"]]);
  });
  it("covers the loser's uncovered part on a partial overlap", () => {
    const text = "Via Roma Marco Bellini";
    const out = mergeDetections([d(9, 22, "PERSON", "ner"), d(0, 14, "ADDRESS", "llm")]);
    expect(out).toEqual([d(0, 22, "ADDRESS", "llm")]);
    expect(text.slice(out[0]!.start, out[0]!.end)).toContain("Bellini");
  });
  it("does not mutate input", () => {
    const input = [d(5, 9, "PERSON", "ner"), d(0, 3, "PERSON", "ner")];
    mergeDetections(input);
    expect(input[0]?.start).toBe(5);
  });
});
