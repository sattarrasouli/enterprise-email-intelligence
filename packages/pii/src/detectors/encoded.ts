/** An `@` as mail and links write it: plain, percent-encoded up to four times over, or as an HTML entity. */
export const AT = "(?:@|%(?:25){0,3}40|&#(?:64|x40);|&commat;)";

const LOCAL = "[A-Za-z0-9._%+-]{1,64}";
const DOMAIN = "[A-Za-z0-9-]{1,63}(?:\\.[A-Za-z0-9-]{1,63})*\\.[A-Za-z]{2,63}";
export const EMAIL_SOURCE = `${LOCAL}${AT}${DOMAIN}`;
/** `mario.rossi=shop.example`, which mailing systems use to put one address inside another. */
const EQUALS_SOURCE = `${LOCAL}=${DOMAIN}`;

const EMAIL_RE = new RegExp(EMAIL_SOURCE);
const EQUALS_RE = new RegExp(EQUALS_SOURCE);
const BOUNCE_RE = new RegExp(`${EQUALS_SOURCE}(?=@)`, "g");

const PERCENT_RUN_RE = /(?:[A-Za-z0-9._+@-]|%[0-9A-Fa-f]{2})+/g;
/** Any percent-encoding except that of the `@`. */
const OTHER_PERCENT_RE = /%(?!(?:25){0,3}40)/;
/** Text decoded three times is taken as it is. */
const MAX_PERCENT_PASSES = 3;

/**
 * Base64 and base64url write an ASCII address with letters and digits only, whatever surrounds it, so a
 * run may be cut at every other character. The shortest address, `a@b.it`, takes 8 characters.
 */
const ALPHANUMERIC_RUN_RE = /[A-Za-z0-9]{8,}/g;
const HEX_RUN_RE = /[0-9A-Fa-f]{12,}/g;

type Range = { start: number; end: number };

/** Leaves invalid sequences as they are. Bytes become single characters, which is enough to find an address. */
function percentDecode(text: string): string {
  let out = text;
  for (let i = 0; i < MAX_PERCENT_PASSES && out.includes("%"); i++) {
    out = out.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  }
  return out;
}

/** Tries every alignment, because the run can start before the encoded data does. */
function decodesToEmail(run: string, encoding: "base64" | "hex", alignments: number): boolean {
  for (let i = 0; i < alignments; i++) {
    if (EMAIL_RE.test(Buffer.from(run.slice(i), encoding).toString("latin1"))) return true;
  }
  return false;
}

function isEncodedEmail(run: string): boolean {
  return (
    decodesToEmail(run, "base64", 4) || (run.match(HEX_RUN_RE) ?? []).some((hex) => decodesToEmail(hex, "hex", 2))
  );
}

/** Whether a URL holds an address, plain, percent-encoded, or as base64, base64url or hex. */
export function urlHoldsEmail(url: string): boolean {
  const decoded = percentDecode(url);
  return (
    EMAIL_RE.test(decoded) || EQUALS_RE.test(decoded) || (decoded.match(ALPHANUMERIC_RUN_RE) ?? []).some(isEncodedEmail)
  );
}

/** Addresses anywhere in the text that `EMAIL_SOURCE` misses, or matches only in part, because they are encoded. */
export function encodedEmails(text: string): Range[] {
  const out: Range[] = [];
  const add = (start: number, value: string) => out.push({ start, end: start + value.length });
  for (const m of text.matchAll(BOUNCE_RE)) add(m.index, m[0]);
  for (const m of text.matchAll(ALPHANUMERIC_RUN_RE)) if (isEncodedEmail(m[0])) add(m.index, m[0]);
  for (const m of text.matchAll(PERCENT_RUN_RE)) {
    if (OTHER_PERCENT_RE.test(m[0]) && EMAIL_RE.test(percentDecode(m[0]))) add(m.index, m[0]);
  }
  return out;
}
