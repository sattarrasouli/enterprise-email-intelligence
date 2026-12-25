import type { Detection, EntityType } from "@eei/core";

export type NerToken = { entity: string; word: string; score: number };

const TYPE_BY_LABEL: Record<string, EntityType> = { PER: "PERSON", LOC: "LOCATION", ORG: "ORG" };
const ALLOWED_GAP = /^[ \-'’]*$/;

/** Case-insensitive indexOf that always returns an index into the original string. */
function indexOfIgnoreCase(text: string, piece: string, from: number): number {
  const lowerText = text.toLowerCase();
  const lowerPiece = piece.toLowerCase();
  if (lowerText.length === text.length) return lowerText.indexOf(lowerPiece, from);
  for (let i = from; i + piece.length <= text.length; i++) {
    if (text.slice(i, i + piece.length).toLowerCase() === lowerPiece) return i;
  }
  return -1;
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

    let found = text.indexOf(piece, cursor);
    if (found < 0) found = indexOfIgnoreCase(text, piece, cursor);
    if (found < 0) continue;
    const end = found + piece.length;
    const gap = text.slice(cursor, found);
    cursor = end;

    const { begin, label } = parseLabel(tok.entity);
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
  return out;
}
