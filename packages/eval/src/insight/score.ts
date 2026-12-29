import type { InsightOutput } from "@eei/core";
import type { Lang } from "../corpus/schema.js";
import type { InsightCase } from "./cases.js";

/** `output` is null when the model gave no usable answer, which counts as wrong in every column. */
export type InsightResult = {
  case: Pick<InsightCase, "lang" | "categories" | "priority" | "needsReply">;
  output: Pick<InsightOutput, "category" | "priority" | "needsReply"> | null;
  latencyMs: number;
  costUsd: number | null;
};

export type InsightScore = {
  n: number;
  category: number;
  priority: number;
  needsReply: number;
  unanswered: number;
  /** Mean over all emails; null without a configured price. */
  costUsd: number | null;
  medianLatencyMs: number;
};

export const INSIGHT_TARGETS = { category: 0.85, priority: 0.8, needsReply: 0.85 } as const;
type Metric = keyof typeof INSIGHT_TARGETS;
const METRICS = Object.keys(INSIGHT_TARGETS) as Metric[];

export function scoreInsights(results: readonly InsightResult[]): InsightScore {
  const n = results.length;
  const share = (isRight: (r: InsightResult & { output: NonNullable<InsightResult["output"]> }) => boolean) =>
    n === 0 ? 0 : results.filter((r) => r.output !== null && isRight({ ...r, output: r.output })).length / n;
  const latencies = results.map((r) => r.latencyMs).sort((a, b) => a - b);
  const costs = results.map((r) => r.costUsd);
  return {
    n,
    category: share((r) => r.case.categories.includes(r.output.category)),
    priority: share((r) => r.output.priority >= r.case.priority[0] && r.output.priority <= r.case.priority[1]),
    needsReply: share((r) => r.output.needsReply === r.case.needsReply),
    unanswered: results.filter((r) => r.output === null).length,
    costUsd: n === 0 || costs.includes(null) ? null : costs.reduce<number>((sum, c) => sum + (c ?? 0), 0) / n,
    medianLatencyMs: latencies[Math.floor(n / 2)] ?? 0,
  };
}

export type ModelResult = { model: string; locality: string; byLang: Partial<Record<Lang, InsightScore>> };

export function insightMisses(results: readonly ModelResult[]): string[] {
  return results.flatMap(({ model, byLang }) =>
    Object.entries(byLang).flatMap(([lang, score]) =>
      METRICS.filter((m) => score[m] < INSIGHT_TARGETS[m]).map(
        (m) => `${model} ${lang}.${m} ${score[m].toFixed(3)} < ${INSIGHT_TARGETS[m]}`,
      ),
    ),
  );
}

/** A Markdown table, ready for the README. Values are cut, not rounded, so nothing looks better than it is. */
export function formatComparison(results: readonly ModelResult[]): string {
  const pct = (x: number) => `${(Math.floor(x * 1000 + 1e-9) / 10).toFixed(1)}%`;
  const rows = results.flatMap(({ model, locality, byLang }) =>
    Object.entries(byLang).map(([lang, s]) =>
      [
        model, locality, lang, pct(s.category), pct(s.priority), pct(s.needsReply), `${s.unanswered}/${s.n}`,
        s.costUsd === null ? "n/a" : `$${(s.costUsd * 1000).toFixed(3)}`, `${(s.medianLatencyMs / 1000).toFixed(1)} s`,
      ].join(" | "),
    ),
  );
  return [
    "| Model | Runs | Language | Category | Priority | Needs reply | No answer | Cost per 1,000 emails | Median time |",
    "|---|---|---|---|---|---|---|---|---|",
    ...rows.map((row) => `| ${row} |`),
  ].join("\n");
}
