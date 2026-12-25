export type TextChunk = { offset: number; text: string };

/**
 * Splits text into chunks of at most `maxChars`, preferring to break after the
 * last newline or space. Each chunk starts `overlap` chars before the previous
 * chunk's end; offsets strictly increase so progress never stalls.
 */
export function chunkText(text: string, maxChars = 1500, overlap = 100): TextChunk[] {
  if (text.length === 0) return [];
  const max = Math.max(1, Math.floor(maxChars));
  const chunks: TextChunk[] = [];
  let start = 0;
  for (;;) {
    let end = Math.min(start + max, text.length);
    if (end < text.length) {
      const window = text.slice(start, end);
      const brk = Math.max(window.lastIndexOf("\n"), window.lastIndexOf(" "));
      if (brk > 0) end = start + brk + 1;
    }
    chunks.push({ offset: start, text: text.slice(start, end) });
    if (end >= text.length) break;
    start = Math.max(end - Math.max(0, Math.floor(overlap)), start + 1);
  }
  return chunks;
}
