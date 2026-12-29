import type { Address, Detection, EntityType } from "@eei/core";
import { AT } from "./detectors/encoded.js";

const MIN_NAME_LENGTH = 3;
const WORD = "[\\p{L}\\p{M}\\p{N}_]";
const NAME_PART_SPLIT = /[^\p{L}\p{M}\p{N}'’-]+/u;

const escapeRegExp = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

function occurrences(text: string, re: RegExp, type: EntityType): Detection[] {
  return Array.from(text.matchAll(re), (m) => ({
    start: m.index,
    end: m.index + m[0].length,
    type,
    source: "header" as const,
    score: 1,
  }));
}

/** Whole name (any whitespace between words) and each part of 3+ characters, on Unicode word boundaries. */
function namePatterns(name: string): RegExp[] {
  const whole = name.trim();
  if (whole.length < MIN_NAME_LENGTH) return [];
  const parts = whole.split(NAME_PART_SPLIT).filter((p) => p.length >= MIN_NAME_LENGTH);
  const sources = [escapeRegExp(whole).replace(/\s+/gu, "\\s+"), ...parts.map(escapeRegExp)];
  return [...new Set(sources)].map((s) => new RegExp(`(?<!${WORD})${s}(?!${WORD})`, "giu"));
}

/** The address as it is or percent-encoded, in whole or in part. Letters and digits are never encoded. */
function addressPattern(address: string): RegExp {
  const source = Array.from(address, (char) => {
    if (char === "@") return AT;
    if (/[A-Za-z0-9]/.test(char)) return char;
    const encoded = Array.from(Buffer.from(char), (b) => `%(?:25){0,3}${b.toString(16).padStart(2, "0")}`).join("");
    return `(?:${escapeRegExp(char)}|${encoded})`;
  });
  return new RegExp(source.join(""), "giu");
}

/**
 * Every case-insensitive occurrence of a participant's display name (and its parts) as PERSON,
 * and of its address as EMAIL.
 */
export function headerDetections(addresses: readonly Address[], text: string): Detection[] {
  const out: Detection[] = [];
  for (const a of addresses) {
    for (const re of a.name ? namePatterns(a.name) : []) out.push(...occurrences(text, re, "PERSON"));
    const address = a.email.trim();
    if (address) out.push(...occurrences(text, addressPattern(address), "EMAIL"));
  }
  return out;
}
