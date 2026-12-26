export const MAX_TEXT_CHARS = 50_000;
/** How far before the limit a newline is still preferred over any whitespace. */
const NEWLINE_WINDOW = 2_000;

const URL_PATTERN = /(?:https?:\/\/|www\.|mailto:)[^\s<>"]+/giu;
const TRAILING_PUNCTUATION = new Set([".", ",", ";", ":", "!", "?", "'"]);
const OPENER_BY_CLOSER: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

export const stripNul = (s: string): string => s.replaceAll("\u0000", "");

const count = (s: string, char: string): number => s.split(char).length - 1;

/** Drops the query and fragment of one URL match, keeping punctuation that belongs to the sentence. */
function stripQuery(url: string): string {
  const start = url.search(/[?#]/);
  if (start < 0) return url;
  const unmatched: Record<string, number> = {};
  for (const [closer, opener] of Object.entries(OPENER_BY_CLOSER)) {
    unmatched[closer] = count(url, closer) - count(url, opener);
  }
  let end = url.length;
  for (; end > start; end--) {
    const char = url[end - 1]!;
    if (TRAILING_PUNCTUATION.has(char)) continue;
    const excess = unmatched[char] ?? 0;
    if (excess <= 0) break;
    unmatched[char] = excess - 1;
  }
  return url.slice(0, start) + url.slice(end);
}

/**
 * Cuts to MAX_TEXT_CHARS, preferably at a newline: a cut at a space can halve a spaced phone number,
 * which the detectors would then miss. Cutting only at whitespace also never splits a surrogate pair.
 */
function truncate(s: string): string {
  if (s.length <= MAX_TEXT_CHARS) return s;
  let cut = s.lastIndexOf("\n", MAX_TEXT_CHARS);
  if (cut < MAX_TEXT_CHARS - NEWLINE_WINDOW) {
    cut = MAX_TEXT_CHARS;
    while (cut > 0 && !/\s/u.test(s[cut]!)) cut--;
  }
  return s.slice(0, cut).trimEnd();
}

/** Removes NUL characters and URL queries/fragments, then applies the length limit. */
export function cleanText(s: string): string {
  return truncate(stripNul(s).replace(URL_PATTERN, stripQuery));
}
