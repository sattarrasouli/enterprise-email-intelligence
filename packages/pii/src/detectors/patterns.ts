import { isIP } from "node:net";
import type { Detection, EntityType } from "@eei/core";
import { electronicFormatIBAN, isValidIBAN } from "ibantools";
import { findPhoneNumbersInText, type CountryCode } from "libphonenumber-js";
import type { Detector } from "../detector.js";
import { luhnValid } from "./luhn.js";

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const IBAN_RE = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/g;
const CARD_RE = /\b\d(?:[ -]?\d){12,18}\b/g;
const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const IPV6_RE = /(?<![\w:])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?![\w:])/g;
const URL_RE = /\bhttps?:\/\/[^\s<>"'[\]]+/gi;
const CODICE_FISCALE_RE = /\b[A-Z]{6}\d{2}[A-EHLMPR-T]\d{2}[A-Z]\d{3}[A-Z]\b/gi;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const AGE_RES: RegExp[] = [
  /(\d{1,3})\s*(?:years?|yrs?)[ -]old/gi,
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

/** Shrink an IBAN candidate from the right, one 4-character group at a time, until valid. */
function validIbanLength(candidate: string): number | null {
  let compact = candidate.replace(/ /g, "");
  while (compact.length >= 15) {
    const formatted = electronicFormatIBAN(compact);
    if (formatted !== null && isValidIBAN(formatted)) return compact.length;
    compact = compact.slice(0, -4);
  }
  return null;
}

/** Map a compact-length prefix back to an offset within the spaced candidate. */
function spacedEnd(candidate: string, compactLen: number): number {
  let seen = 0;
  for (let i = 0; i < candidate.length; i++) {
    if (candidate[i] !== " ") seen++;
    if (seen === compactLen) return i + 1;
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

function phones(text: string, defaultCountry: string): Detection[] {
  let found;
  try {
    found = findPhoneNumbersInText(text, { defaultCountry: defaultCountry as CountryCode });
  } catch {
    return [];
  }
  return found.map((p) => hit(p.startsAt, p.endsAt, "PHONE"));
}

function cards(text: string): Detection[] {
  const out: Detection[] = [];
  for (const m of matches(CARD_RE, text)) {
    if (luhnValid(m.value.replace(/[ -]/g, ""))) out.push(hit(m.start, m.end, "CARD"));
  }
  return out;
}

function ips(text: string): Detection[] {
  const out: Detection[] = [];
  for (const m of matches(IPV4_RE, text)) out.push(hit(m.start, m.end, "IP"));
  for (const m of matches(IPV6_RE, text)) {
    if (isIP(m.value) === 6) out.push(hit(m.start, m.end, "IP"));
  }
  return out;
}

function urlsWithQuery(text: string): Detection[] {
  const out: Detection[] = [];
  for (const m of matches(URL_RE, text)) {
    const trimmed = m.value.replace(/[.,;:!?)]+$/, "");
    if (/\?[^\s#]/.test(trimmed)) out.push(hit(m.start, m.start + trimmed.length, "URL"));
  }
  return out;
}

function simple(text: string, re: RegExp, type: EntityType): Detection[] {
  return Array.from(matches(re, text), (m) => hit(m.start, m.end, type));
}

/** Synchronous direct-class detections. Safe to run on already-sanitized text. */
export function detectDirectPatterns(text: string, defaultPhoneCountry: string): Detection[] {
  return [
    ...simple(text, EMAIL_RE, "EMAIL"),
    ...phones(text, defaultPhoneCountry),
    ...ibans(text),
    ...cards(text),
    ...ips(text),
    ...urlsWithQuery(text),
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
