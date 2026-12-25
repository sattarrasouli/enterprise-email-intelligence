import type { PiiClass } from "@eei/core";
import type { Lang } from "./corpus/schema.js";
import { meetsTargets, type PiiScore } from "./score.js";

/** Tripwire hits fail closed without leaking, but more than this share of a language's emails fails the gate. */
export const TRIPWIRE_MAX_RATE = 0.01;
const LANGS: Lang[] = ["en", "it"];

/**
 * The eval gate: recall and precision targets (meetsTargets), plus no detector errors, timeouts or
 * invalid inputs at all, and at most 1% tripwire hits per language. Failed-closed emails count as
 * caught in recall, so without these checks a broken detector would keep the gate green.
 */
export function decideGate(s: PiiScore, classes: PiiClass[]): { pass: boolean; misses: string[] } {
  const misses = [...meetsTargets(s, classes).misses];
  for (const l of LANGS) {
    const { failures: f, emails } = s[l];
    const errors = (["detector_failed", "detector_timeout", "invalid_input"] as const).filter((r) => f[r] > 0);
    if (errors.length > 0) misses.push(`${l}.errors ${errors.map((r) => `${r} ${f[r]}`).join(", ")}`);
    if (emails > 0 && f.tripwire / emails > TRIPWIRE_MAX_RATE) {
      misses.push(`${l}.tripwire ${f.tripwire}/${emails} > ${TRIPWIRE_MAX_RATE * 100}%`);
    }
  }
  return { pass: misses.length === 0, misses };
}
