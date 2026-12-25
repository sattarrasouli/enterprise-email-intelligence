import { classOf, type EntityType, type PiiClass } from "@eei/core";
import type { SanitizeResult } from "@eei/pii";
import type { CorpusEmail, GoldSpan, Lang } from "./corpus/schema.js";

export type ClassScore = { recall: number; n: number };
export type FailReason = Extract<SanitizeResult, { ok: false }>["reason"];
/**
 * `failedClosed` is the sum of `failures`. A failed-closed email leaks nothing, so its gold spans count
 * as caught; the gate (gate.ts) fails the run on detector errors and on too many tripwires instead.
 */
export type LangScore = Record<PiiClass, ClassScore> & {
  precision: number;
  emails: number;
  failures: Record<FailReason, number>;
  failedClosed: number;
};
export type PiiScore = Record<Lang, LangScore>;

const CLASSES: PiiClass[] = ["direct", "quasi", "special"];
const TARGETS: Record<PiiClass, number> = { direct: 0.99, quasi: 0.95, special: 0.95 };
const PRECISION_TARGET = 0.85;
const LANGS: Lang[] = ["en", "it"];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const DIGIT_RUN = 6;
const DIGIT_TYPES = new Set<EntityType>(["IBAN", "CARD", "PHONE", "ACCOUNT", "GOV_ID"]);

function wordMatch(value: string, haystacks: string[]): boolean {
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(value)}(?![\\p{L}\\p{N}])`, "iu");
  return haystacks.some((h) => re.test(h));
}

/** Whole-value rule: case-insensitive substring; values under 3 chars must match on word boundaries. */
function wholeLeak(value: string, haystacks: string[]): boolean {
  if (value.length >= 3) {
    const v = value.toLowerCase();
    return haystacks.some((h) => h.toLowerCase().includes(v));
  }
  return wordMatch(value, haystacks);
}

/** A PERSON span leaks if any name part of 3+ characters survives. */
function personLeak(value: string, haystacks: string[]): boolean {
  const parts = value.split(/[\s-]+/).filter((p) => p.length >= 3);
  if (parts.length === 0) return wholeLeak(value, haystacks);
  return parts.some((p) => wordMatch(p, haystacks));
}

/** Digit-bearing spans leak if any run of 6+ of their digits survives in the digit-only projection. */
function digitLeak(value: string, haystacks: string[]): boolean {
  if (wholeLeak(value, haystacks)) return true;
  const digits = value.replace(/\D/g, "");
  if (digits.length < DIGIT_RUN) return false;
  const projections = haystacks.map((h) => h.replace(/\D/g, ""));
  for (let i = 0; i + DIGIT_RUN <= digits.length; i++) {
    const run = digits.slice(i, i + DIGIT_RUN);
    if (projections.some((p) => p.includes(run))) return true;
  }
  return false;
}

function leaks(type: EntityType, value: string, haystacks: string[]): boolean {
  if (type === "PERSON") return personLeak(value, haystacks);
  if (DIGIT_TYPES.has(type)) return digitLeak(value, haystacks);
  return wholeLeak(value, haystacks);
}

function goldValue(email: CorpusEmail, g: GoldSpan): string {
  return (g.field === "subject" ? email.raw.subject : email.raw.text).slice(g.start, g.end);
}

type Tally = { caught: number; n: number };

export function scorePii(items: { email: CorpusEmail; result: SanitizeResult }[]): PiiScore {
  const recall: Record<Lang, Record<PiiClass, Tally>> = {
    en: { direct: { caught: 0, n: 0 }, quasi: { caught: 0, n: 0 }, special: { caught: 0, n: 0 } },
    it: { direct: { caught: 0, n: 0 }, quasi: { caught: 0, n: 0 }, special: { caught: 0, n: 0 } },
  };
  const prec = { en: { hit: 0, total: 0 }, it: { hit: 0, total: 0 } };
  const noFailures = (): Record<FailReason, number> => ({
    invalid_input: 0, detector_failed: 0, detector_timeout: 0, tripwire: 0,
  });
  const failures: Record<Lang, Record<FailReason, number>> = { en: noFailures(), it: noFailures() };
  const emails = { en: 0, it: 0 };

  for (const { email, result } of items) {
    const { lang } = email;
    const shift = email.raw.subject.length + 2;
    emails[lang]++;
    if (!result.ok) failures[lang][result.reason]++;
    const haystacks = result.ok ? [result.email.subject, result.email.text] : [];
    for (const g of email.gold) {
      const cls = classOf(g.type);
      if (cls === null) continue;
      const t = recall[lang][cls];
      t.n++;
      if (!result.ok || !leaks(g.type, goldValue(email, g), haystacks)) t.caught++;
    }
    if (result.ok) {
      const spans = email.gold.map((g) => {
        const start = g.field === "subject" ? g.start : g.start + shift;
        return { start, end: start + (g.end - g.start) };
      });
      for (const d of result.detections) {
        prec[lang].total++;
        if (spans.some((s) => d.start < s.end && s.start < d.end)) prec[lang].hit++;
      }
    }
  }

  const lang = (l: Lang): LangScore => {
    const r = (c: PiiClass): ClassScore => {
      const t = recall[l][c];
      return { recall: t.n === 0 ? 1 : t.caught / t.n, n: t.n };
    };
    const p = prec[l];
    return {
      direct: r("direct"), quasi: r("quasi"), special: r("special"),
      precision: p.total === 0 ? 1 : p.hit / p.total,
      emails: emails[l],
      failures: failures[l],
      failedClosed: Object.values(failures[l]).reduce((a, b) => a + b, 0),
    };
  };
  return { en: lang("en"), it: lang("it") };
}

export function meetsTargets(s: PiiScore, classes: PiiClass[]): { pass: boolean; misses: string[] } {
  const misses: string[] = [];
  for (const l of LANGS) {
    for (const c of CLASSES) {
      if (!classes.includes(c)) continue;
      const v = s[l][c].recall;
      if (v < TARGETS[c]) misses.push(`${l}.${c} ${v.toFixed(3)} < ${TARGETS[c]}`);
    }
    if (s[l].precision < PRECISION_TARGET) {
      misses.push(`${l}.precision ${s[l].precision.toFixed(3)} < ${PRECISION_TARGET}`);
    }
  }
  return { pass: misses.length === 0, misses };
}
