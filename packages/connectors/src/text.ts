export const MAX_TEXT_CHARS = 50_000;
/** How far before the limit a newline is still preferred over any whitespace. */
const NEWLINE_WINDOW = 2_000;

const URL_START = "(?:https?://|www\\.|mailto:)";
const URL_END = /[\s<>"“”«»]/u;
const TRAILING_PUNCTUATION = new Set([".", ",", ";", ":", "!", "?", "'"]);
const OPENER_BY_CLOSER: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
/** Quotes that double as apostrophes end a URL only when the matching quote opened it. */
const OPENER_BY_QUOTE: Record<string, string> = { "'": "'", "’": "‘" };

export const stripNul = (s: string): string => s.replaceAll("\u0000", "");

/**
 * Removes NUL and characters that show nothing but split a word, which would hide it from the detectors.
 * Joiners and direction marks matter in some scripts and in emoji, so they go only between ASCII characters.
 */
export const stripInvisible = (s: string): string =>
  stripNul(s)
    .replace(/[\u00AD\u200B\u2060\uFEFF]/gu, "")
    .replace(/(?<=[!-~])[\u200C-\u200F\u202A-\u202E\u2066-\u2069]+(?=[!-~])/gu, "");

export const startsWithUrl = (s: string): boolean => new RegExp(`^${URL_START}`, "iu").test(s);

/** Where the URL at `start` ends: at whitespace, or at a bracket or quote that it did not open. */
function urlEnd(s: string, start: number): number {
  const openedBy = s[start - 1];
  const depth: Record<string, number> = {};
  let i = start;
  for (; i < s.length && !URL_END.test(s[i]!); i++) {
    const char = s[i]!;
    if (openedBy !== undefined && OPENER_BY_QUOTE[char] === openedBy) break;
    if (char === "(" || char === "[" || char === "{") depth[char] = (depth[char] ?? 0) + 1;
    const opener = OPENER_BY_CLOSER[char];
    if (opener === undefined) continue;
    if (!depth[opener]) break;
    depth[opener]--;
  }
  return i;
}

/** Drops the query and fragment of one URL, keeping punctuation that belongs to the sentence. */
function stripQuery(url: string): string {
  const start = url.search(/[?#]/);
  if (start < 0) return url;
  let end = url.length;
  while (end > start && TRAILING_PUNCTUATION.has(url[end - 1]!)) end--;
  return url.slice(0, start) + url.slice(end);
}

/** Removes the query and fragment of every URL, in one pass over the text. */
export function stripUrlQueries(s: string): string {
  const pattern = new RegExp(URL_START, "giu");
  let out = "";
  let copied = 0;
  for (let m = pattern.exec(s); m; m = pattern.exec(s)) {
    const end = urlEnd(s, m.index);
    out += s.slice(copied, m.index) + stripQuery(s.slice(m.index, end));
    copied = pattern.lastIndex = end;
  }
  return out + s.slice(copied);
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

/** Removes invisible characters and URL queries/fragments, then applies the length limit. */
export function cleanText(s: string): string {
  return truncate(stripUrlQueries(stripInvisible(s)));
}
