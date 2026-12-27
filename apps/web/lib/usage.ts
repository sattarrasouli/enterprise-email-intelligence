import type { Usage } from "./api";

/** The days of a period added up, per task and model. */
export function sumUsage(rows: readonly Usage[]): Omit<Usage, "day">[] {
  const sums = new Map<string, Omit<Usage, "day">>();
  for (const { day: _day, ...row } of rows) {
    const key = `${row.task} ${row.model}`;
    const sum = sums.get(key);
    if (!sum) {
      sums.set(key, row);
      continue;
    }
    const runs = sum.runs + row.runs;
    sums.set(key, {
      ...sum,
      runs,
      failed: sum.failed + row.failed,
      inputTokens: sum.inputTokens + row.inputTokens,
      outputTokens: sum.outputTokens + row.outputTokens,
      costUsd: sum.costUsd === null && row.costUsd === null ? null : (sum.costUsd ?? 0) + (row.costUsd ?? 0),
      averageMs: (sum.averageMs * sum.runs + row.averageMs * row.runs) / runs,
    });
  }
  return [...sums.values()];
}
