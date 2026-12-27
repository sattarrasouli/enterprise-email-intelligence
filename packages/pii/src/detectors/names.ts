import type { Detection } from "@eei/core";
import { alignTokens, type NerToken } from "./align.js";

type Classify = (text: string) => Promise<NerToken[]>;

/** An organisation this long is no name, and might not fit the model. */
const MAX_NAME_LENGTH = 100;

/**
 * The model takes many less common names for organisations, which are left in the text. An ORG right next
 * to a PERSON is the rest of that name. Any other is shown to the model again in a sentence about a person.
 */
export async function relabelNames(
  text: string,
  found: readonly Detection[],
  classify: Classify,
  signal: AbortSignal,
): Promise<Detection[]> {
  const people = found.filter((d) => d.type === "PERSON");
  const starts = new Set(people.map((d) => d.start));
  const ends = new Set(people.map((d) => d.end));
  const answers = new Map<string, boolean>();

  const secondLook = async (value: string): Promise<boolean> => {
    const known = answers.get(value);
    if (known !== undefined) return known;
    signal.throwIfAborted();
    const sentence = `${value} wrote:`;
    const dets = alignTokens(sentence, await classify(sentence));
    const answer = dets.some((d) => d.type === "PERSON" && d.start < value.length);
    answers.set(value, answer);
    return answer;
  };

  const out: Detection[] = [];
  for (const d of found) {
    const isName =
      d.type === "ORG" &&
      d.end - d.start <= MAX_NAME_LENGTH &&
      ((text[d.start - 1] === " " && ends.has(d.start - 1)) ||
        (text[d.end] === " " && starts.has(d.end + 1)) ||
        (await secondLook(text.slice(d.start, d.end))));
    out.push(isName ? { ...d, type: "PERSON" } : d);
  }
  return out;
}

/** Capitalised words that stand next to a name without being part of it. */
const NOT_A_NAME = new Set(
  (
    "dear hi hello hey thanks regards from with and on the ask call mr mrs ms dr " +
    "monday tuesday wednesday thursday friday saturday sunday " +
    "january february march april may june july august september october november december " +
    "ciao salve gentile caro cara buongiorno buonasera egregio egregia spettabile grazie saluti da con e il la " +
    "sig signor signora dott dottor dottoressa " +
    "lunedì martedì mercoledì giovedì venerdì sabato domenica " +
    "gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre"
  ).split(" "),
);
const PARTICLES = new Set(
  "lo la li le di de del della dello dei degli dal dalla da dos das van von der den ter el al".split(" "),
);
const LOWERCASE_PARTICLES = new Set(["van", "von", "der", "den", "ter"]);

const NAME_WORD = "[\\p{L}\\p{M}][\\p{L}\\p{M}'’-]*";
const NEXT_WORD_RE = new RegExp(` (${NAME_WORD})(?![\\p{L}\\p{M}\\p{N}@])`, "uy");
const PREVIOUS_WORD_RE = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}@.])(${NAME_WORD}) $`, "u");
const CAPITALISED_RE = /^\p{Lu}.*\p{Ll}/u;
/** How far back to look for the word before a name. */
const WORD_WINDOW = 60;

type Kind = "name" | "particle" | "other";

function kindOf(word: string): Kind {
  if (LOWERCASE_PARTICLES.has(word)) return "particle";
  if (!CAPITALISED_RE.test(word)) return "other";
  const lower = word.toLowerCase();
  if (PARTICLES.has(lower)) return "particle";
  return NOT_A_NAME.has(lower) ? "other" : "name";
}

function nextWord(text: string, end: number): string | undefined {
  NEXT_WORD_RE.lastIndex = end;
  return NEXT_WORD_RE.exec(text)?.[1];
}

function previousWord(text: string, start: number): string | undefined {
  return PREVIOUS_WORD_RE.exec(text.slice(Math.max(0, start - WORD_WINDOW), start))?.[1];
}

/** Where the name word next to `at` ends (or starts), stepping over at most two particles, or `at` if there is none. */
function extend(text: string, at: number, side: 1 | -1): number {
  let to = at;
  for (let i = 0; i < 3; i++) {
    const word = side === 1 ? nextWord(text, to) : previousWord(text, to);
    const kind = word === undefined ? "other" : kindOf(word);
    if (kind === "other") return at;
    to += side * (word!.length + 1);
    if (kind === "name") return to;
  }
  return at;
}

/** The model often finds only the first name or the surname. Takes in the other one, and lets go of a greeting. */
export function completeNames(text: string, found: readonly Detection[]): Detection[] {
  return found.map((d) => {
    if (d.type !== "PERSON") return d;
    let { start, end } = d;
    const words = text.slice(start, end).split(" ");
    while (words.length > 1 && NOT_A_NAME.has(words[0]!.toLowerCase()) && !PARTICLES.has(words[0]!.toLowerCase())) {
      start += words.shift()!.length + 1;
    }
    if (words.filter((w) => kindOf(w) === "name").length === 1) {
      const right = extend(text, end, 1);
      if (right !== end) end = right;
      else start = extend(text, start, -1);
    }
    return { ...d, start, end };
  });
}
