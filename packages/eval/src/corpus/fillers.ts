import { type EntityType } from "@eei/core";
import { cities } from "@eei/pii";
import { getExampleNumber, type CountryCode } from "libphonenumber-js";
import examples from "libphonenumber-js/examples.mobile.json" with { type: "json" };
import { EN_FIRST, EN_LAST, FOLD, IT_FIRST, IT_LAST } from "./names.js";
import { PHRASES } from "./phrases.js";
import type { Rng } from "./rng.js";
import type { Lang } from "./schema.js";

export type Person = { first: string; last: string; full: string };

const NAMES = { en: [EN_FIRST, EN_LAST], it: [IT_FIRST, IT_LAST] } as const;
const DOMAINS = ["acme-demo.example", "northwind-test.example", "contoso-sample.example", "mail-demo.example"];
const digits = (rng: Rng, n: number) => Array.from({ length: n }, () => rng.int(0, 9)).join("");
const letters = (rng: Rng, n: number) =>
  Array.from({ length: n }, () => String.fromCharCode(65 + rng.int(0, 25))).join("");

export function person(rng: Rng, lang: Lang): Person {
  const [first, last] = NAMES[lang];
  const f = rng.pick(first);
  const l = rng.pick(last);
  return { first: f, last: l, full: `${f} ${l}` };
}

export function emailFor(rng: Rng, p: Person): string {
  return `${FOLD(p.first)}.${FOLD(p.last)}@${rng.pick(DOMAINS)}`;
}

/** French RIB key: 97 - (89*bank + 15*branch + 3*account) mod 97, so the BBAN passes national validation too. */
function frBban(rng: Rng): string {
  const bank = digits(rng, 5);
  const branch = digits(rng, 5);
  const account = digits(rng, 11);
  const key = 97n - ((89n * BigInt(bank) + 15n * BigInt(branch) + 3n * BigInt(account)) % 97n);
  return `${bank}${branch}${account}${String(key).padStart(2, "0")}`;
}

/** ISO 7064 mod-97-10 check digits, so the IBAN is structurally valid but belongs to nobody. */
export function makeIban(rng: Rng): string {
  const country = rng.pick(["IT", "DE", "FR"] as const);
  const bban =
    country === "IT" ? letters(rng, 1) + digits(rng, 22) : country === "DE" ? digits(rng, 18) : frBban(rng);
  const numeric = (bban + country + "00").replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  const check = String(98 - Number(BigInt(numeric) % 97n)).padStart(2, "0");
  const iban = `${country}${check}${bban}`;
  return rng.int(0, 1) === 0 ? iban : (iban.match(/.{1,4}/g) ?? [iban]).join(" ");
}

export function luhnCheckDigit(partial: string): number {
  let sum = 0;
  for (let i = 0; i < partial.length; i++) {
    let d = Number(partial[partial.length - 1 - i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return (10 - (sum % 10)) % 10;
}

export function makeCard(rng: Rng): string {
  const partial = rng.pick(["4111", "5555"]) + digits(rng, 11);
  const card = partial + String(luhnCheckDigit(partial));
  return (card.match(/.{4}/g) ?? [card]).join(rng.pick([" ", "-"]));
}

function makePhone(rng: Rng, lang: Lang): string {
  const country = rng.pick(["IT", "GB", "US"] as const);
  const n = getExampleNumber(country as CountryCode, examples);
  if (!n) throw new Error("no example number");
  const home = lang === "it" ? "IT" : "GB";
  return country === home && rng.int(0, 1) === 0 ? n.formatNational() : n.formatInternational();
}

function makeGovId(rng: Rng, lang: Lang): string {
  if (lang === "en") return `9${digits(rng, 2)}-${digits(rng, 2)}-${digits(rng, 4)}`;
  const month = rng.pick([..."ABCDEHLMPRST"]);
  return `${letters(rng, 6)}${digits(rng, 2)}${month}${digits(rng, 2)}${letters(rng, 1)}${digits(rng, 3)}${letters(rng, 1)}`;
}

const MONTHS = {
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  it: ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"],
};

function makeDob(rng: Rng, lang: Lang): string {
  const y = rng.int(1950, 2002);
  const m = rng.int(1, 12);
  const d = rng.int(1, 28);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (rng.int(0, 1) === 0) return `${d} ${MONTHS[lang][m - 1]} ${y}`;
  return lang === "en" ? `${pad(m)}/${pad(d)}/${y}` : `${pad(d)}/${pad(m)}/${y}`;
}

function makeAge(rng: Rng, lang: Lang): string {
  const n = rng.int(19, 89);
  if (lang === "en") return rng.pick([`${n} years old`, `aged ${n}`, `${n}-year-old`]);
  return rng.pick([`di ${n} anni`, `${n}enne`]);
}

function makeAddress(rng: Rng, lang: Lang): string {
  const street = rng.pick(PHRASES[lang].STREET);
  const n = rng.int(1, 140);
  return lang === "en" ? `${n} ${street}` : `${street} ${n}`;
}

function makeUrl(rng: Rng): string {
  const host = rng.pick(["portal", "docs", "billing"]);
  return `https://${host}.${rng.pick(DOMAINS)}/r/${digits(rng, 5)}?ref=${letters(rng, 6).toLowerCase()}${digits(rng, 3)}`;
}

function makeIp(rng: Rng): string {
  const net = rng.pick(["192.0.2", "198.51.100", "203.0.113"]);
  return `${net}.${rng.int(2, 250)}`;
}

function makeLocation(rng: Rng, lang: Lang): string {
  const c = rng.pick(cities);
  return lang === "it" ? (c.aliases[0] ?? c.name) : c.name;
}

const PHRASE_TYPES = [
  "JOB_TITLE", "EMPLOYER", "ORG", "NATIONALITY", "HEALTH", "RELIGION", "ETHNICITY",
  "SEXUAL_ORIENTATION", "POLITICAL", "UNION", "BIOMETRIC",
] as const;

/** One fresh value for an entity type. */
export function fillEntity(rng: Rng, lang: Lang, type: EntityType): string {
  switch (type) {
    case "PERSON": return person(rng, lang).full;
    case "EMAIL": return emailFor(rng, person(rng, lang));
    case "PHONE": return makePhone(rng, lang);
    case "ADDRESS": return makeAddress(rng, lang);
    case "IBAN": return makeIban(rng);
    case "CARD": return makeCard(rng);
    case "GOV_ID": return makeGovId(rng, lang);
    case "ACCOUNT": return `ACC-${digits(rng, 8)}`;
    case "IP": return makeIp(rng);
    case "URL": return makeUrl(rng);
    case "DATE_OF_BIRTH": return makeDob(rng, lang);
    case "LOCATION": return makeLocation(rng, lang);
    case "AGE": return makeAge(rng, lang);
    default: {
      if (!(PHRASE_TYPES as readonly string[]).includes(type)) throw new Error("no filler for type");
      return rng.pick(PHRASES[lang][type as (typeof PHRASE_TYPES)[number]]);
    }
  }
}
