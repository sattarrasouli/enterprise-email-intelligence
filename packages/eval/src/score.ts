import { classOf, type PiiClass } from "@eei/core";
import type { SanitizeResult } from "@eei/pii";
import type { CorpusEmail, GoldSpan, Lang } from "./corpus/schema.js";

export type ClassScore = { recall: number; n: number };
export type LangScore = Record<PiiClass, ClassScore> & { precision: number; failedClosed: number };
export type PiiScore = Record<Lang, LangScore>;

const CLASSES: PiiClass[] = ["direct", "quasi", "special"];
const TARGETS: Record<PiiClass, number> = { direct: 0.99, quasi: 0.95, special: 0.95 };
const PRECISION_TARGET = 0.85;
const LANGS: Lang[] = ["en", "it"];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Case-insensitive; values under 3 chars must match on word boundaries to avoid false "leaks". */
function leaks(value: string, haystacks: string[]): boolean {
  if (value.length >= 3) {
    const v = value.toLowerCase();
    return haystacks.some((h) => h.toLowerCase().includes(v));
  }
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(value)}(?![\\p{L}\\p{N}])`, "iu");
  return haystacks.some((h) => re.test(h));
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
  const failed = { en: 0, it: 0 };

  for (const { email, result } of items) {
    const { lang } = email;
    const shift = email.raw.subject.length + 2;
    if (!result.ok) failed[lang]++;
    const haystacks = result.ok ? [result.email.subject, result.email.text] : [];
    for (const g of email.gold) {
      const cls = classOf(g.type);
      if (cls === null) continue;
      const t = recall[lang][cls];
      t.n++;
      if (!result.ok || !leaks(goldValue(email, g), haystacks)) t.caught++;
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
      failedClosed: failed[l],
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
