import { isIP } from "node:net";
import type { Detection, EntityType } from "@eei/core";
import { electronicFormatIBAN, isValidIBAN } from "ibantools";
import { findPhoneNumbersInText, getCountries, type CountryCode } from "libphonenumber-js";
import type { Detector } from "../detector.js";
import { EMAIL_SOURCE, encodedEmails, urlHoldsEmail } from "./encoded.js";
import { luhnValid } from "./luhn.js";

const EMAIL_RE = new RegExp(EMAIL_SOURCE, "g");
const IBAN_RE = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/gi;
const CARD_RE = /\b\d(?:[ -]?\d){12,18}\b/g;
const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const IPV6_RE = /(?<![\w:])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?![\w:])/g;
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'[\]]+/gi;
const TRAILING_PUNCTUATION = new Set(".,;:!?)");
/** Surname, name, birth date and place, check letter; a single space may separate the groups. */
const CODICE_FISCALE_RE = /\b[A-Z]{3} ?[A-Z]{3} ?\d{2}[A-EHLMPR-T]\d{2} ?[A-Z]\d{3} ?[A-Z]\b/gi;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
/** Upper-case prefix, dash, 6+ digits: `ACC-36550882`, `CUST-0012345`. Five-digit ticket IDs stay out. */
const PREFIXED_ID_RE = /\b[A-Z]{2,5}-\d{6,12}\b/g;
/** A digit run (6+ digits, with dashes or in groups of 3+ digits) right after an account keyword; order and invoice numbers stay out. */
const KEYWORD_ACCOUNT_RE =
  /\b(?:account|acct|customer|client|member|policy|medical\s+record|conto|cliente|tessera|polizza|cartella)(?:\s+(?:number|no\.?|num\.?|nr\.?|n\.|id|numero))?\s*(?:is|è)?\s*[:#]?\s*(\d{3,6}(?: \d{3,6}){1,3}|\d(?:-?\d){5,17})\b/dgi;
const STREET_SUFFIX =
  "Street|St|Road|Rd|Lane|Ln|Avenue|Ave|Close|Way|Row|Hill|View|Drive|Dr|Court|Ct|Place|Pl|Boulevard|Blvd|" +
  "Crescent|Terrace|Square|Gardens|Grove|Mews|Parade|Walk|Rise|Green|Park|Highway|Hwy|Circle";
/** House number, 1-3 capitalised words, street type: `47 Quarry Road`, `221B Baker Street`. */
const EN_ADDRESS_RE = new RegExp(`\\b\\d{1,5}[A-Z]?\\s+(?:\\p{Lu}[\\p{L}'’-]*\\s+){1,3}(?:${STREET_SUFFIX})\\b`, "gu");
const IT_STREET_TYPE = "Via|Viale|Vicolo|Vico|Corso|Piazza|Piazzale|Largo|Strada|Lungomare|Lungotevere|Contrada|Borgo|Salita";
const IT_PARTICLE = "da|di|de|del|dei|degli|delle|della|dello|al|alla|ai|alle";
/** Street type, name words (capitalised or particles), civic number: `Via dei Tigli 12`, `Viale Monza 25/B`. */
const IT_ADDRESS_RE = new RegExp(
  `\\b(?:${IT_STREET_TYPE})\\s+(?:(?:\\p{Lu}[\\p{L}'’.-]*|${IT_PARTICLE})\\s+|(?:dell|d|all|sull)['’]){0,4}` +
    `\\p{Lu}[\\p{L}'’.-]*,?\\s+\\d{1,4}(?:\\/[A-Za-z0-9]{1,3}|[A-Za-z])?(?![\\p{L}\\p{N}])`,
  "gu",
);
const MONTH =
  "January|February|March|April|May|June|July|August|September|October|November|December|" +
  "Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec|" +
  "gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre";
const YEAR = "(?:19|20)\\d{2}";
const FULL_DATE =
  `\\d{1,2}[/.-]\\d{1,2}[/.-]${YEAR}|${YEAR}-\\d{1,2}-\\d{1,2}|` +
  `\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${MONTH}),?\\s+${YEAR}|(?:${MONTH})\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+${YEAR}`;
const BIRTH_KEYWORD = "born|birth|birthday|d\\.?o\\.?b\\.?|nat[oaie]|nascita|compleanno";
/** A full date up to 60 characters after a birth keyword on the same line. */
const DOB_DATE_RE = new RegExp(
  `(?<!\\p{L})(?:${BIRTH_KEYWORD})(?!\\p{L})[^\\n]{0,60}?(?<![\\p{L}\\p{N}])(${FULL_DATE})(?![\\p{L}\\p{N}])`,
  "dgiu",
);
/** A bare year straight after `born in` / `nato nel`. */
const DOB_YEAR_RE = new RegExp(`(?<!\\p{L})(?:born\\s+in|nat[oaie]\\s+nel)\\s+(${YEAR})(?!\\p{N})`, "dgiu");
const AGE_RES: RegExp[] = [
  /(\d{1,3})[\s-]*(?:years?|yrs?)[\s-]+old\b/gi,
  /\baged?\s+(\d{1,3})\b/gi,
  /\bho\s+(\d{1,3})\s+anni\b/gi,
  /\b(\d{1,3})enne\b/gi,
  /\bdi\s+(\d{1,3})\s+anni\b/gi,
];

function hit(start: number, end: number, type: EntityType): Detection {
  return { start, end, type, source: "pattern", score: 1 };
}

function* matches(re: RegExp, text: string): Generator<{ start: number; end: number; value: string }> {
  for (const m of text.matchAll(re)) {
    yield { start: m.index, end: m.index + m[0].length, value: m[0] };
  }
}

/** Shrink an IBAN candidate from the right, one non-space character at a time, until valid. */
function validIbanLength(candidate: string): number | null {
  let compact = candidate.replace(/ /g, "").toUpperCase();
  while (compact.length >= 15) {
    const formatted = electronicFormatIBAN(compact);
    if (formatted !== null && isValidIBAN(formatted)) return compact.length;
    compact = compact.slice(0, -1);
  }
  return null;
}

/** Map a count of significant (non space/dash) characters back to an offset within the candidate. */
function spacedEnd(candidate: string, significantLen: number): number {
  let seen = 0;
  for (let i = 0; i < candidate.length; i++) {
    if (candidate[i] !== " " && candidate[i] !== "-") seen++;
    if (seen === significantLen) return i + 1;
  }
  return candidate.length;
}

function ibans(text: string): Detection[] {
  const out: Detection[] = [];
  for (const m of matches(IBAN_RE, text)) {
    const len = validIbanLength(m.value);
    if (len !== null) out.push(hit(m.start, m.start + spacedEnd(m.value, len), "IBAN"));
  }
  return out;
}

const COUNTRIES = new Set<string>(getCountries());

function assertCountry(country: string): CountryCode {
  if (!COUNTRIES.has(country)) throw new Error("Unsupported defaultPhoneCountry");
  return country as CountryCode;
}

/**
 * National formats tried after the default country: the main English-speaking markets, since mail is
 * English or Italian. Countries whose national plan accepts bare 8-digit runs (e.g. DE, IE) are left
 * out because they read order and invoice numbers as phones.
 */
const FALLBACK_PHONE_COUNTRIES: readonly CountryCode[] = ["GB", "US"];

function phones(text: string, defaultCountry: CountryCode): Detection[] {
  const out: Detection[] = [];
  for (const country of [defaultCountry, ...FALLBACK_PHONE_COUNTRIES.filter((c) => c !== defaultCountry)]) {
    for (const p of findPhoneNumbersInText(text, { defaultCountry: country })) {
      if (!out.some((d) => p.startsAt < d.end && d.start < p.endsAt)) out.push(hit(p.startsAt, p.endsAt, "PHONE"));
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

function cards(text: string): Detection[] {
  const out: Detection[] = [];
  for (const m of matches(CARD_RE, text)) {
    const digits = m.value.replace(/[ -]/g, "");
    for (let n = Math.min(19, digits.length); n >= 13; n--) {
      if (luhnValid(digits.slice(0, n))) {
        out.push(hit(m.start, m.start + spacedEnd(m.value, n), "CARD"));
        break;
      }
    }
  }
  return out;
}

function accounts(text: string): Detection[] {
  return [...simple(text, PREFIXED_ID_RE, "ACCOUNT"), ...captured(text, KEYWORD_ACCOUNT_RE, "ACCOUNT")];
}

/** The first capture group of each match. */
function captured(text: string, re: RegExp, type: EntityType): Detection[] {
  const out: Detection[] = [];
  for (const m of text.matchAll(re)) {
    const [start, end] = m.indices?.[1] ?? [0, 0];
    if (end > start) out.push(hit(start, end, type));
  }
  return out;
}

function birthDates(text: string): Detection[] {
  return [...captured(text, DOB_DATE_RE, "DATE_OF_BIRTH"), ...captured(text, DOB_YEAR_RE, "DATE_OF_BIRTH")].sort(
    (a, b) => a.start - b.start,
  );
}

function ips(text: string): Detection[] {
  const out: Detection[] = [];
  for (const m of matches(IPV4_RE, text)) out.push(hit(m.start, m.end, "IP"));
  for (const m of matches(IPV6_RE, text)) {
    if (isIP(m.value) === 6) out.push(hit(m.start, m.end, "IP"));
  }
  return out;
}

/** First path segments that put a person's handle in the next segment: `/in/<handle>`, `/u/<handle>`, `/book/<handle>`. */
const PROFILE_SEGMENTS = new Set([
  "u", "user", "users", "member", "members", "profile", "profiles", "people", "person",
  "staff", "author", "authors", "in", "book", "booking", "bookings",
]);

/**
 * A URL is personal when it carries a query string, an address in any encoding, a `~user` or `@handle`
 * segment, or a handle under a profile segment.
 */
function isPersonalUrl(url: string): boolean {
  if (/\?[^\s#]/.test(url) || urlHoldsEmail(url)) return true;
  let segments: string[];
  try {
    segments = new URL(/^www\./i.test(url) ? `http://${url}` : url).pathname.split("/").filter((p) => p.length > 0);
  } catch {
    return false;
  }
  if (segments.some((p) => /^[~@]./.test(p))) return true;
  const [first, second] = segments;
  return first !== undefined && second !== undefined && PROFILE_SEGMENTS.has(first.toLowerCase());
}

function personalUrls(text: string): Detection[] {
  const out: Detection[] = [];
  for (const m of matches(URL_RE, text)) {
    let length = m.value.length;
    while (TRAILING_PUNCTUATION.has(m.value[length - 1]!)) length--;
    if (isPersonalUrl(m.value.slice(0, length))) out.push(hit(m.start, m.start + length, "URL"));
  }
  return out;
}

function simple(text: string, re: RegExp, type: EntityType): Detection[] {
  return Array.from(matches(re, text), (m) => hit(m.start, m.end, type));
}

/** Synchronous direct-class detections. Safe to run on already-sanitized text. */
export function detectDirectPatterns(text: string, defaultPhoneCountry: string): Detection[] {
  const country = assertCountry(defaultPhoneCountry);
  return [
    ...simple(text, EMAIL_RE, "EMAIL"),
    ...encodedEmails(text).map(({ start, end }) => hit(start, end, "EMAIL")),
    ...phones(text, country),
    ...ibans(text),
    ...cards(text),
    ...ips(text),
    ...accounts(text),
    ...simple(text, EN_ADDRESS_RE, "ADDRESS"),
    ...simple(text, IT_ADDRESS_RE, "ADDRESS"),
    ...birthDates(text),
    ...personalUrls(text),
    ...simple(text, CODICE_FISCALE_RE, "GOV_ID"),
    ...simple(text, SSN_RE, "GOV_ID"),
  ];
}

function agePhrases(text: string): Detection[] {
  const out: Detection[] = [];
  for (const re of AGE_RES) {
    for (const m of matches(re, text)) {
      const n = Number(/\d+/.exec(m.value)?.[0]);
      if (n >= 1 && n <= 120) out.push(hit(m.start, m.end, "AGE"));
    }
  }
  return out;
}

export function createPatternDetector(opts: { defaultPhoneCountry: string }): Detector {
  assertCountry(opts.defaultPhoneCountry);
  return {
    name: "pattern",
    detect(text, signal) {
      if (signal.aborted) {
        return Promise.reject(new DOMException("Aborted", "AbortError"));
      }
      return Promise.resolve([...detectDirectPatterns(text, opts.defaultPhoneCountry), ...agePhrases(text)]);
    },
  };
}
