import { getExampleNumber, parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/max";
import examples from "libphonenumber-js/examples.mobile.json";
import { describe, expect, it } from "vitest";
import { fillEntity } from "./fillers.js";
import { makeRng } from "./rng.js";

const COUNTRIES: CountryCode[] = ["IT", "GB", "US"];
const sample = (type: "PHONE" | "ACCOUNT", lang: "en" | "it", n = 300) => {
  const rng = makeRng(lang === "en" ? 42 : 43);
  return Array.from({ length: n }, () => fillEntity(rng, lang, type));
};

describe("phone filler", () => {
  const phones = [...sample("PHONE", "en"), ...sample("PHONE", "it")];

  it("produces varied numbers, not the library's example numbers", () => {
    const examplesNsn = COUNTRIES.map((c) => getExampleNumber(c, examples)!.number as string);
    expect(new Set(phones.map((p) => p.replace(/\D/g, ""))).size).toBeGreaterThan(phones.length * 0.9);
    for (const p of phones) {
      const e164 = COUNTRIES.map((c) => parsePhoneNumberFromString(p, c)).find((n) => n?.isValid())?.number;
      expect(examplesNsn).not.toContain(e164);
    }
  });

  it("only produces numbers that are valid for one of IT, GB, US", () => {
    for (const p of phones) {
      const valid = COUNTRIES.some((c) => parsePhoneNumberFromString(p, c)?.isValid() === true);
      expect(valid, "phone should be valid").toBe(true);
    }
  });
});

describe("account filler", () => {
  for (const lang of ["en", "it"] as const) {
    it(`varies ${lang} account formats, prefixes and lengths`, () => {
      const accounts = sample("ACCOUNT", lang);
      const shapes = new Set(accounts.map((a) => a.replace(/\d/g, "9")));
      expect(shapes.size).toBeGreaterThanOrEqual(6);
      expect(accounts.filter((a) => a.startsWith("ACC-")).length).toBeLessThan(accounts.length / 3);
      expect(new Set(accounts.map((a) => a.replace(/\D/g, "").length)).size).toBeGreaterThanOrEqual(3);
      expect(accounts.some((a) => /^[a-z]/.test(a) && /\d{4} ?\d{4}$/.test(a))).toBe(true);
    });
  }

  it("includes keyword-prefixed bare digits in both languages", () => {
    expect(sample("ACCOUNT", "en").some((a) => /^account number \d+$/.test(a))).toBe(true);
    expect(sample("ACCOUNT", "it").some((a) => /^conto n\. \d{4} \d{4}$/.test(a))).toBe(true);
  });
});
