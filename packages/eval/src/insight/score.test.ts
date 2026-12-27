import { describe, expect, it } from "vitest";
import { templateSlots, ALLOWED_SLOTS } from "../corpus/generate.js";
import { insightCases } from "./cases.js";
import { formatComparison, insightMisses, type InsightResult, scoreInsights } from "./score.js";

const gold = { lang: "en", categories: ["billing"], priority: [1, 2], needsReply: true } as InsightResult["case"];
const right = { category: "billing", priority: 2, needsReply: true } as const;
const result = (output: InsightResult["output"], costUsd: number | null = 0.001): InsightResult => ({
  case: gold, output, latencyMs: 100, costUsd,
});

describe("insight eval", () => {
  it("scores answers and counts a missing one as wrong", () => {
    const s = scoreInsights([result(right), result({ ...right, category: "sales", priority: 3 }), result(null), result(right)]);
    expect(s).toMatchObject({ n: 4, category: 0.5, priority: 0.5, needsReply: 0.75, unanswered: 1, medianLatencyMs: 100 });
    expect(s.costUsd).toBeCloseTo(0.001);
    expect(scoreInsights([result(right, null)]).costUsd).toBeNull();
  });

  it("lists misses and prints a table", () => {
    const bad = { model: "m", locality: "cloud", byLang: { en: scoreInsights([result(null)]) } };
    expect(insightMisses([bad])).toHaveLength(3);
    expect(formatComparison([bad])).toContain("| m | cloud | en | 0.0% |");
  });

  it("has valid labels and slots, each case in both languages", () => {
    expect(insightCases.filter((c) => c.lang === "en")).toHaveLength(insightCases.length / 2);
    for (const c of insightCases) {
      expect(c.priority[0]).toBeLessThanOrEqual(c.priority[1]);
      for (const slot of templateSlots(c.email)) expect(ALLOWED_SLOTS).toContain(slot);
    }
  });
});
