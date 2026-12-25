import { type EntityType } from "@eei/core";
import { cities } from "@eei/pii";
import { parsePhoneNumberFromString, type PhoneNumber } from "libphonenumber-js/max";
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

const MAIL_DOMAINS = ["fakemail.example", "webmail-demo.example", "inbox-test.example"];

/** Corporate-style, webmail-style, plus-addressed and numeric handles, all on fictional .example domains. */
export function emailFor(rng: Rng, p: Person): string {
  const f = FOLD(p.first);
  const l = FOLD(p.last);
  switch (rng.int(0, 5)) {
    case 0: return `${f}.${l}@${rng.pick(DOMAINS)}`;
    case 1: return `${f}${l}${rng.int(1, 99)}@${rng.pick(MAIL_DOMAINS)}`;
    case 2: return `${f.slice(0, 1)}${l}@${rng.pick(DOMAINS)}`;
    case 3: return `${f}.${l}+${rng.pick(["news", "bills", "work"])}@${rng.pick(MAIL_DOMAINS)}`;
    case 4: return `user${digits(rng, 7)}@${rng.pick(MAIL_DOMAINS)}`;
    default: return `${f}_${l}@${rng.pick(MAIL_DOMAINS)}`;
  }
}

/** French RIB key: 97 - (89*bank + 15*branch + 3*account) mod 97, so the BBAN passes national validation too. */
function frBban(rng: Rng): string {
  const bank = digits(rng, 5);
  const branch = digits(rng, 5);
  const account = digits(rng, 11);
  const key = 97n - ((89n * BigInt(bank) + 15n * BigInt(branch) + 3n * BigInt(account)) % 97n);
  return `${bank}${branch}${account}${String(key).padStart(2, "0")}`;
}

/** Spanish CCC control digits, so the BBAN passes national validation too. */
function esBban(rng: Rng): string {
  const bankBranch = digits(rng, 8);
  const account = digits(rng, 10);
  const dc = (num: string, weights: number[]) => {
    const sum = [...num].reduce((a, ch, i) => a + Number(ch) * (weights[i] ?? 0), 0);
    const r = 11 - (sum % 11);
    return r === 11 ? 0 : r === 10 ? 1 : r;
  };
  const d1 = dc(`00${bankBranch}`, [1, 2, 4, 8, 5, 10, 9, 7, 3, 6]);
  const d2 = dc(account, [1, 2, 4, 8, 5, 10, 9, 7, 3, 6]);
  return `${bankBranch}${d1}${d2}${account}`;
}

/** ISO 7064 mod-97-10 check digits, so the IBAN is structurally valid but belongs to nobody. */
export function makeIban(rng: Rng): string {
  const country = rng.pick(["IT", "DE", "FR", "ES", "NL"] as const);
  const bban = {
    IT: () => letters(rng, 1) + digits(rng, 22),
    DE: () => digits(rng, 18),
    FR: () => frBban(rng),
    ES: () => esBban(rng),
    NL: () => letters(rng, 4) + digits(rng, 10),
  }[country]();
  const numeric = (bban + country + "00").replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  const check = String(98 - Number(BigInt(numeric) % 97n)).padStart(2, "0");
  const iban = `${country}${check}${bban}`;
  switch (rng.int(0, 3)) {
    case 0: return iban;
    case 1: return (iban.match(/.{1,4}/g) ?? [iban]).join(" ");
    case 2: return iban.toLowerCase();
    default: return (iban.toLowerCase().match(/.{1,4}/g) ?? [iban]).join(" ");
  }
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
  const amex = rng.int(0, 4) === 0;
  const partial = amex ? rng.pick(["34", "37"]) + digits(rng, 12) : rng.pick(["4111", "5555"]) + digits(rng, 11);
  const card = partial + String(luhnCheckDigit(partial));
  if (rng.int(0, 2) === 0) return card;
  const groups = amex ? [card.slice(0, 4), card.slice(4, 10), card.slice(10)] : (card.match(/.{4}/g) ?? [card]);
  return groups.join(rng.pick([" ", "-"]));
}

/** Random national significant numbers per country, mobile or landline shaped. */
const PHONE_CANDIDATE = {
  IT: (rng: Rng) => (rng.int(0, 1) === 0 ? `3${digits(rng, 9)}` : `0${digits(rng, rng.int(5, 9))}`),
  GB: (rng: Rng) => (rng.int(0, 1) === 0 ? `7${digits(rng, 9)}` : `${rng.pick(["1", "2"])}${digits(rng, 9)}`),
  US: (rng: Rng) => `${rng.int(2, 9)}${rng.int(0, 8)}${rng.int(0, 9)}${rng.int(2, 9)}${digits(rng, 6)}`,
};

/** A random number that full libphonenumber metadata accepts as valid for one of IT, GB, US. */
function randomPhone(rng: Rng): { country: keyof typeof PHONE_CANDIDATE; n: PhoneNumber } {
  const country = rng.pick(["IT", "GB", "US"] as const);
  for (let attempt = 0; attempt < 500; attempt++) {
    const n = parsePhoneNumberFromString(PHONE_CANDIDATE[country](rng), country);
    if (n?.isValid()) return { country, n };
  }
  throw new Error(`no valid ${country} phone after 500 attempts`);
}

function makePhone(rng: Rng, lang: Lang): string {
  const { country, n } = randomPhone(rng);
  const national = n.formatNational();
  const [head = "", ...rest] = national.split(" ");
  switch (rng.int(0, 5)) {
    case 0: return n.formatInternational();
    case 1: return n.format("E.164");
    case 2: return n.formatInternational().replace(/ /g, ".");
    case 3: return national.startsWith("(") ? national : `(${head}) ${rest.join(" ")}`.trim();
    case 4: return national.replace(/[ ()-]/g, "");
    default: return lang === "it" && country === "IT" ? national : n.formatInternational();
  }
}

function makeGovId(rng: Rng, lang: Lang): string {
  if (lang === "en") {
    let area = rng.int(100, 665);
    if (area === 666) area = 667;
    return `${area}-${String(rng.int(1, 99)).padStart(2, "0")}-${String(rng.int(1, 9999)).padStart(4, "0")}`;
  }
  const month = rng.pick([..."ABCDEHLMPRST"]);
  const cf = `${letters(rng, 6)}${digits(rng, 2)}${month}${digits(rng, 2)}${letters(rng, 1)}${digits(rng, 3)}${letters(rng, 1)}`;
  switch (rng.int(0, 2)) {
    case 0: return cf;
    case 1: return cf.toLowerCase();
    default: return `${cf.slice(0, 6)} ${cf.slice(6, 11)} ${cf.slice(11)}`;
  }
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
  switch (rng.int(0, 3)) {
    case 0: return `${d} ${MONTHS[lang][m - 1]} ${y}`;
    case 1: return `${y}-${pad(m)}-${pad(d)}`;
    case 2: return lang === "en" ? `${MONTHS.en[m - 1]} ${d}, ${y}` : `${d}/${m}/${y}`;
    default: return lang === "en" ? `${pad(m)}/${pad(d)}/${y}` : `${pad(d)}/${pad(m)}/${y}`;
  }
}

/** Self-contained phrase, e.g. "born in 1980". */
function makeDobPhrase(rng: Rng, lang: Lang): string {
  const y = rng.int(1950, 2002);
  return lang === "en" ? `born in ${y}` : `nato nel ${y}`;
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

/** Personal links only: generic company links are not PII by design. */
function makeUrl(rng: Rng, p: Person): string {
  const host = rng.pick(["portal", "docs", "billing", "cal", "profile"]);
  const base = `https://${host}.${rng.pick(DOMAINS)}`;
  const f = FOLD(p.first);
  const l = FOLD(p.last);
  switch (rng.int(0, 3)) {
    case 0: return `${base}/r/${digits(rng, 5)}?ref=${letters(rng, 6).toLowerCase()}${digits(rng, 3)}`;
    case 1: return `${base}/u/${f}.${l}`;
    case 2: return `${base}/book/${f}-${l.slice(0, 1)}`;
    default: return `${base}/members/${f}${l}${rng.int(1, 99)}`;
  }
}

/** Prefixed IDs and keyword-prefixed bare digits in several lengths, not one fixed `ACC-` shape. */
function makeAccount(rng: Rng, lang: Lang): string {
  const run = () => digits(rng, rng.int(6, 10));
  const grouped = () => `${digits(rng, 4)} ${digits(rng, 4)}`;
  const prefixed = () => `${rng.pick(["ACC", "CUST", "CLI", "MBR", "AC"])}-${run()}`;
  const keyword =
    lang === "en"
      ? [`account number ${run()}`, `acct no. ${run()}`, `customer ID ${run()}`, `member no. ${grouped()}`]
      : [`conto n. ${grouped()}`, `numero cliente ${run()}`, `codice cliente ${run()}`, `tessera n. ${run()}`];
  switch (rng.int(0, 3)) {
    case 0: return prefixed();
    case 1: return run();
    default: return rng.pick(keyword);
  }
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
    case "ACCOUNT": return makeAccount(rng, lang);
    case "IP": return makeIp(rng);
    case "URL": return makeUrl(rng, person(rng, lang));
    case "DATE_OF_BIRTH": return makeDob(rng, lang);
    case "LOCATION": return makeLocation(rng, lang);
    case "AGE": return makeAge(rng, lang);
    default: {
      if (!(PHRASE_TYPES as readonly string[]).includes(type)) throw new Error("no filler for type");
      return rng.pick(PHRASES[lang][type as (typeof PHRASE_TYPES)[number]]);
    }
  }
}

export function fillDobPhrase(rng: Rng, lang: Lang): string {
  return makeDobPhrase(rng, lang);
}

export function fillEvent(rng: Rng, lang: Lang, kind: "HEALTH_EVENT" | "RELIGION_EVENT"): string {
  return rng.pick(PHRASES[lang][kind]);
}
