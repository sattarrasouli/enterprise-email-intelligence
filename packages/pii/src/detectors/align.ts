import type { Detection, EntityType } from "@eei/core";

export type NerToken = { entity: string; word: string; score: number };

const TYPE_BY_LABEL: Record<string, EntityType> = { PER: "PERSON", LOC: "LOCATION", ORG: "ORG" };
const ALLOWED_GAP = /^[ \-'’]*$/;

const WORD_CHAR = /[\p{L}\p{M}\p{N}'’-]/u;
const ALNUM = /[\p{L}\p{N}]/u;
const MAX_FREE_GAP = 3;

/** Case-insensitive indexOf that always returns an index into the original string. */
function indexOfIgnoreCase(text: string, lowerText: string, piece: string, from: number): number {
  const lowerPiece = piece.toLowerCase();
  if (lowerText.length === text.length && lowerPiece.length === piece.length) {
    return lowerText.indexOf(lowerPiece, from);
  }
  for (let i = from; i + piece.length <= text.length; i++) {
    if (text.slice(i, i + piece.length).toLowerCase() === lowerPiece) return i;
  }
  return -1;
}

function snapEnd(text: string, end: number): number {
  while (end < text.length && WORD_CHAR.test(text[end]!)) end++;
  return end;
}

function snapStart(text: string, start: number): number {
  while (start > 0 && WORD_CHAR.test(text[start - 1]!)) start--;
  return start;
}

function parseLabel(entity: string): { begin: boolean; label: string } {
  const m = /^([BI])-(.+)$/.exec(entity);
  return m ? { begin: m[1] === "B", label: m[2]! } : { begin: false, label: entity };
}

type Current = { start: number; end: number; type: EntityType; score: number };

export function alignTokens(text: string, tokens: NerToken[], minScore = 0.5): Detection[] {
  const out: Detection[] = [];
  let cursor = 0;
  let cur: Current | null = null;
  let lowerText: string | null = null;

  const flush = () => {
    if (cur && cur.score >= minScore) {
      out.push({ start: cur.start, end: cur.end, type: cur.type, source: "ner", score: cur.score });
    }
    cur = null;
  };

  for (const tok of tokens) {
    const subword = tok.word.startsWith("##");
    const piece = tok.word.replace(/^(##|▁)/, "");
    if (piece.length === 0) continue;

    const { begin, label } = parseLabel(tok.entity);
    let found = text.indexOf(piece, cursor);
    if (found < 0) {
      lowerText ??= text.toLowerCase();
      found = indexOfIgnoreCase(text, lowerText, piece, cursor);
    }
    if (found < 0) continue;
    if (!begin) {
      const skipped = text.slice(cursor, found);
      if (skipped.length > MAX_FREE_GAP && ALNUM.test(skipped)) continue;
    }
    const end = found + piece.length;
    // Gap is measured from the word-snapped end of the open entity, so a
    // stripped accent (e.g. "ò" -> "o") does not break the entity.
    const gap = cur ? text.slice(Math.min(snapEnd(text, cur.end), found), found) : "";
    cursor = end;

    const type = TYPE_BY_LABEL[label];
    if (!type) {
      flush(); // MISC or unknown label: drop and break any open entity
      continue;
    }

    const gapOk = cur !== null && (subword ? gap === "" : ALLOWED_GAP.test(gap));
    if (cur && !begin && cur.type === type && gapOk) {
      cur.end = end;
      cur.score = Math.min(cur.score, tok.score);
    } else {
      flush();
      cur = { start: found, end, type, score: tok.score };
    }
  }
  flush();
  return mergeTouching(out.map((d) => ({ ...d, start: snapStart(text, d.start), end: snapEnd(text, d.end) })));
}

function mergeTouching(dets: Detection[]): Detection[] {
  const merged: Detection[] = [];
  for (const d of dets) {
    const prev = merged[merged.length - 1];
    if (prev && prev.type === d.type && d.start <= prev.end) {
      prev.end = Math.max(prev.end, d.end);
      prev.score = Math.min(prev.score, d.score);
    } else merged.push(d);
  }
  return merged;
}
