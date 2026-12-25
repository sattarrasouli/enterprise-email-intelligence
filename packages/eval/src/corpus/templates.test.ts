import { describe, expect, it } from "vitest";
import { ALLOWED_SLOTS, generateCorpus, templateSlots } from "./generate.js";
import { EN_FIRST, EN_LAST, IT_FIRST, IT_LAST } from "./names.js";
import { enBaseTemplates, enTemplates } from "./templates/en.js";
import { enVariants } from "./templates/en-variants.js";
import { itBaseTemplates, itTemplates } from "./templates/it.js";
import { itVariants } from "./templates/it-variants.js";

const sorted = (xs: string[]) => [...xs].sort().join(",");
const sets = [
  ["en", enTemplates, enBaseTemplates, enVariants],
  ["it", itTemplates, itBaseTemplates, itVariants],
] as const;

describe("template validity", () => {
  for (const [lang, all, base, variants] of sets) {
    it(`${lang}: braces are balanced and every slot is known`, () => {
      for (const t of all) {
        const text = `${t.subject}\n${t.body}`;
        expect(text.split("{{").length, text).toBe(text.split("}}").length);
        expect(text.replace(/\{\{[A-Z_]+\}\}/g, "")).not.toMatch(/\{\{|\}\}|\{|\}/);
        for (const s of templateSlots(t)) expect(ALLOWED_SLOTS.has(s), `${lang} slot ${s}`).toBe(true);
      }
    });
    it(`${lang}: has at least 20 variants, each a slot-preserving paraphrase of a base template`, () => {
      expect(variants.length).toBeGreaterThanOrEqual(20);
      expect(all).toEqual([...base, ...variants]);
      const baseKeys = new Set(base.map((t) => sorted(templateSlots(t))));
      for (const v of variants) expect(baseKeys.has(sorted(templateSlots(v))), v.subject).toBe(true);
      const texts = new Set(all.map((t) => `${t.subject}\n${t.body}`));
      expect(texts.size).toBe(all.length);
    });
    it(`${lang}: AGE_PHRASE frames never take an article or "Ho/I am" directly`, () => {
      for (const t of all) {
        expect(t.body).not.toMatch(/\b(a|an) \{\{AGE_PHRASE\}\}/);
        expect(t.body).not.toMatch(/\b(I am|I'm|Ho|Sono) \{\{AGE_PHRASE\}\}/);
      }
    });
  }
  it("it: RELIGION is never used after a plural 'siete'", () => {
    for (const t of itTemplates) expect(t.body).not.toMatch(/siete \{\{RELIGION\}\}/);
  });
});

describe("multi-word surnames", () => {
  it("stay whole in the name lists", () => {
    expect(EN_LAST).toContain("Van der Berg");
    expect(IT_LAST).toEqual(expect.arrayContaining(["De Luca", "Lo Giudice", "De Santoro"]));
    for (const bare of ["De", "Van", "Der", "Lo", "Di", "Dal", "Della", "Le"]) {
      expect(EN_LAST).not.toContain(bare);
      expect(IT_LAST).not.toContain(bare);
    }
  });
  it("gold PERSON spans are a first name or first name + whole surname", () => {
    const corpus = generateCorpus({ seed: 3, perLang: 400, langs: ["en", "it"] });
    for (const c of corpus) {
      const [firsts, lasts] = c.lang === "en" ? [EN_FIRST, EN_LAST] : [IT_FIRST, IT_LAST];
      for (const g of c.gold.filter((x) => x.type === "PERSON")) {
        const text = (g.field === "subject" ? c.raw.subject : c.raw.text).slice(g.start, g.end);
        const ok = firsts.includes(text) || firsts.some((f) => text.startsWith(`${f} `) && lasts.includes(text.slice(f.length + 1)));
        expect(ok, text).toBe(true);
      }
    }
  });
  it("corpus actually contains multi-word surnames", () => {
    const corpus = generateCorpus({ seed: 3, perLang: 400, langs: ["en", "it"] });
    const names = corpus.map((c) => c.raw.from.name ?? "");
    expect(names.some((n) => /\b(De Luca|Van der Berg|Lo Giudice|De Santoro)$/.test(n))).toBe(true);
  });
});
