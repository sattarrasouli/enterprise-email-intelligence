import type { PiiClass } from "@eei/core";
import type { Lang } from "./corpus/schema.js";
import type { PiiScore } from "./score.js";

export type DetectorName = "patterns" | "ner" | "llm";

export type EvalConfig = {
  langs: Lang[];
  perLang: number;
  seed: number;
  detectors: DetectorName[];
  classes: PiiClass[];
  level: "standard" | "strict";
  models: { ner: string | null; llm: string | null };
};

/** Everything a report holds: scores and run metadata. Never email text or detected values. */
export type EvalReport = {
  createdAt: string;
  gitSha: string;
  config: EvalConfig;
  scores: PiiScore;
  targets: { pass: boolean; misses: string[] };
};

const ALL_CLASSES: PiiClass[] = ["direct", "quasi", "special"];
const LANGS: Lang[] = ["en", "it"];
const CLASS_WIDTH = Math.max(...ALL_CLASSES.map((c) => c.length));

/** Three decimals, truncated: 0.9895 prints as 0.989, never as a passing 0.990. */
const fmt = (x: number): string => (Math.floor(x * 1000 + 1e-9) / 1000).toFixed(3);

/**
 * One line per language and class (`en  direct  0.990 (n=120)`), then precision and failedClosed, then
 * failed-closed counts by reason, per language.
 */
export function formatTable(s: PiiScore, classes: PiiClass[] = ALL_CLASSES): string {
  const lines: string[] = [];
  for (const l of LANGS) {
    for (const c of ALL_CLASSES) {
      if (!classes.includes(c)) continue;
      const { recall, n } = s[l][c];
      lines.push(`${l}  ${c.padEnd(CLASS_WIDTH)} ${fmt(recall)} (n=${n})`);
    }
    lines.push(`${l}  precision ${fmt(s[l].precision)}  failedClosed ${s[l].failedClosed}`);
    const f = s[l].failures;
    lines.push(
      `${l}  failures  detector_failed ${f.detector_failed}  detector_timeout ${f.detector_timeout}  ` +
        `invalid_input ${f.invalid_input}  tripwire ${f.tripwire}/${s[l].emails}`,
    );
  }
  return lines.join("\n");
}

export function buildReport(r: {
  score: PiiScore;
  config: EvalConfig;
  targets: { pass: boolean; misses: string[] };
  gitSha: string;
  createdAt: Date;
}): EvalReport {
  return {
    createdAt: r.createdAt.toISOString(),
    gitSha: r.gitSha,
    config: r.config,
    scores: r.score,
    targets: r.targets,
  };
}

/** `pii-<ISO>.json` with `:` replaced, so the name is valid on every filesystem. */
export function reportFileName(at: Date): string {
  return `pii-${at.toISOString().replace(/:/g, "-")}.json`;
}
