import { expect, it } from "vitest";
import { sumUsage } from "./usage";

it("adds up days, weighs the time and keeps an unknown cost unknown", () => {
  const row = { day: "1", task: "analyze" as const, model: "a", runs: 1, failed: 0, inputTokens: 10, outputTokens: 1, costUsd: null, averageMs: 100 };
  expect(sumUsage([row, { ...row, day: "2", runs: 3, averageMs: 200 }, { ...row, model: "b", costUsd: 1 }, { ...row, model: "b", costUsd: null }])).toMatchObject([
    { model: "a", runs: 4, inputTokens: 20, costUsd: null, averageMs: 175 },
    { model: "b", costUsd: 1 },
  ]);
});
