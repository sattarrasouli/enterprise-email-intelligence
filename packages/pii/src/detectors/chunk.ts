export type TextChunk = { offset: number; text: string };

/** How far forward an overlap start may move to land on a word boundary. */
const SNAP_SLACK = 20;
const MAX_SPLIT_DEPTH = 32;
const CONTEXTUAL_CHUNK_CHARS = 6000;

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;
const isSpace = (ch: string | undefined): boolean => ch !== undefined && /\s/.test(ch);

/** True when a cut at `i` would separate the two halves of a surrogate pair. */
function splitsPair(text: string, i: number): boolean {
  return i > 0 && i < text.length && isHigh(text.charCodeAt(i - 1)) && isLow(text.charCodeAt(i));
}

/**
 * Picks where the next chunk starts: `overlap` chars before `end`, moved forward to just after
 * whitespace when one is within SNAP_SLACK, and never inside a surrogate pair.
 */
function overlapStart(text: string, end: number, overlap: number, floor: number): number {
  let s = Math.max(end - overlap, floor);
  if (s < end && !isSpace(text[s - 1])) {
    const limit = Math.min(s + SNAP_SLACK, end);
    for (let j = s; j < limit; j++) {
      if (isSpace(text[j])) {
        s = j + 1;
        break;
      }
    }
  }
  return splitsPair(text, s) ? s + 1 : s;
}

/**
 * What the contextual detector gives the local model at a time. The sanitizer allows every detector its
 * time limit once per chunk, because the model's time grows with the length of the text.
 */
export const contextualChunks = (text: string): TextChunk[] => chunkText(text, CONTEXTUAL_CHUNK_CHARS, 200);

/**
 * Splits text into chunks of at most `maxChars` (one more if needed to keep a surrogate pair whole),
 * preferring to break after the last newline or space. Each chunk starts about `overlap` chars before
 * the previous chunk's end, at a word boundary when one is near; offsets strictly increase.
 */
export function chunkText(text: string, maxChars = 1500, overlap = 100): TextChunk[] {
  if (text.length === 0) return [];
  const max = Math.max(1, Math.floor(maxChars));
  const ov = Math.max(0, Math.floor(overlap));
  const chunks: TextChunk[] = [];
  let start = 0;
  for (;;) {
    let end = Math.min(start + max, text.length);
    if (end < text.length) {
      const window = text.slice(start, end);
      const brk = Math.max(window.lastIndexOf("\n"), window.lastIndexOf(" "));
      if (brk > 0) end = start + brk + 1;
    }
    if (splitsPair(text, end)) end = end - 1 > start ? end - 1 : end + 1;
    chunks.push({ offset: start, text: text.slice(start, end) });
    if (end >= text.length) break;
    start = overlapStart(text, end, ov, start + 1);
  }
  return chunks;
}

/** Cuts `text` near its middle, after whitespace when possible. Returns null if it cannot shrink. */
function halve(text: string, overlap: number): [TextChunk, TextChunk] | null {
  if (text.length < 2) return null;
  const mid = Math.floor(text.length / 2);
  let cut = -1;
  for (let d = 0; d < mid && cut < 0; d++) {
    if (isSpace(text[mid - d - 1])) cut = mid - d;
    else if (mid + d < text.length - 1 && isSpace(text[mid + d])) cut = mid + d + 1;
  }
  if (cut < 0) cut = splitsPair(text, mid) ? mid + 1 : mid;
  if (cut <= 0 || cut >= text.length) return null;
  const right = overlapStart(text, cut, Math.min(overlap, Math.floor(cut / 2)), 1);
  return [
    { offset: 0, text: text.slice(0, cut) },
    { offset: right, text: text.slice(right) },
  ];
}

/**
 * Re-splits a chunk, halving recursively, until every piece is at most `maxTokens` by `countTokens`.
 * Throws (without echoing text) if a piece cannot be made to fit, so the caller fails closed.
 */
export async function fitChunkToTokens(
  chunk: TextChunk,
  countTokens: (text: string) => Promise<number>,
  maxTokens: number,
  overlap = 50,
): Promise<TextChunk[]> {
  const out: TextChunk[] = [];
  const visit = async (c: TextChunk, depth: number): Promise<void> => {
    if ((await countTokens(c.text)) <= maxTokens) {
      out.push(c);
      return;
    }
    const halves = depth < MAX_SPLIT_DEPTH ? halve(c.text, overlap) : null;
    if (!halves) throw new Error(`NER chunk of ${c.text.length} chars does not fit ${maxTokens} tokens`);
    for (const h of halves) await visit({ offset: c.offset + h.offset, text: h.text }, depth + 1);
  };
  await visit(chunk, 0);
  return out;
}
