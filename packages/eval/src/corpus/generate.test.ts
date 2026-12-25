import { RawEmailSchema, ENTITY_TYPES } from "@eei/core";
import { describe, expect, it } from "vitest";
import { generateCorpus } from "./generate.js";
import { enTemplates } from "./templates/en.js";
import { itTemplates } from "./templates/it.js";
import { templateSlots } from "./generate.js";

const opts = { seed: 1, perLang: 50, langs: ["en", "it"] as ("en" | "it")[] };

describe("generateCorpus", () => {
  const corpus = generateCorpus(opts);

  it("returns perLang emails per language", () => {
    expect(corpus).toHaveLength(100);
    expect(corpus.filter((c) => c.lang === "it")).toHaveLength(50);
  });

  it("is deterministic for a seed and differs across seeds", () => {
    expect(generateCorpus(opts)).toEqual(corpus);
    expect(generateCorpus({ ...opts, seed: 2 })).not.toEqual(corpus);
  });

  it("produces schema-valid raw emails with unique ids", () => {
    for (const c of corpus) expect(RawEmailSchema.safeParse(c.raw).success).toBe(true);
    expect(new Set(corpus.map((c) => c.id)).size).toBe(100);
  });

  it("gold spans slice to the filled values and stay in bounds", () => {
    for (const c of corpus) {
      for (const g of c.gold) {
        const field = g.field === "subject" ? c.raw.subject : c.raw.text;
        expect(g.start).toBeGreaterThanOrEqual(0);
        expect(g.end).toBeGreaterThan(g.start);
        expect(g.end).toBeLessThanOrEqual(field.length);
        expect(field.slice(g.start, g.end).length).toBe(g.end - g.start);
        expect(field).not.toContain("{{");
      }
    }
  });

  it("covers every entity type except ORG in each language", () => {
    for (const lang of ["en", "it"] as const) {
      const seen = new Set(corpus.filter((c) => c.lang === lang).flatMap((c) => c.gold.map((g) => g.type)));
      for (const t of ENTITY_TYPES) if (t !== "ORG") expect(seen.has(t), `${lang} ${t}`).toBe(true);
    }
  });

  it("gold values match their type shape", () => {
    const v = (type: string) =>
      corpus.flatMap((c) =>
        c.gold.filter((g) => g.type === type).map((g) => (g.field === "subject" ? c.raw.subject : c.raw.text).slice(g.start, g.end)),
      );
    for (const x of v("EMAIL")) expect(x).toMatch(/@/);
    for (const x of v("IBAN")) expect(x).toMatch(/^[A-Z]{2}\d{2}/);
    for (const x of v("IBAN")) {
      const c = x.replace(/ /g, "");
      const n = (c.slice(4) + c.slice(0, 4)).replace(/[A-Z]/g, (ch) => String(ch.charCodeAt(0) - 55));
      expect(BigInt(n) % 97n).toBe(1n);
    }
    for (const x of v("CARD")) {
      const d = x.replace(/\D/g, "");
      const sum = [...d].reverse().reduce((a, ch, i) => {
        const k = Number(ch) * (i % 2 === 1 ? 2 : 1);
        return a + (k > 9 ? k - 9 : k);
      }, 0);
      expect(sum % 10).toBe(0);
      expect(d).toMatch(/^(4111|5555)/);
    }
    for (const x of v("IP")) expect(x).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  });
});

describe("templates", () => {
  for (const [lang, ts] of [["en", enTemplates], ["it", itTemplates]] as const) {
    it(`${lang}: at least 40 templates, 5 without PII, each type 3+ times`, () => {
      expect(ts.length).toBeGreaterThanOrEqual(40);
      const slotsOf = ts.map((t) => templateSlots(t));
      expect(slotsOf.filter((s) => s.length === 0).length).toBeGreaterThanOrEqual(5);
      for (const type of ENTITY_TYPES) {
        if (type === "ORG") continue;
        const n = slotsOf.filter((s) => s.some((x) => x === type || (type === "AGE" && x === "AGE_PHRASE"))).length;
        expect(n, `${lang} ${type}`).toBeGreaterThanOrEqual(3);
      }
    });
    it(`${lang}: has quoted replies, signatures and header names in body`, () => {
      expect(ts.filter((t) => t.body.includes("\n> ")).length).toBeGreaterThanOrEqual(3);
      expect(ts.filter((t) => t.body.includes("\n-- \n")).length).toBeGreaterThanOrEqual(3);
      expect(ts.filter((t) => /\{\{(FROM|TO)_NAME\}\}/.test(t.body)).length).toBeGreaterThanOrEqual(3);
    });
  }
});
