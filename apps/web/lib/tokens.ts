/** A stretch of plain text, or a sealed value. `value` is there once it was revealed. */
export type Segment = { text: string } | { token: string; label: string; value?: string };

const TOKEN = /\[([A-Z_]+)_(\d+)\]/g;

const LABELS: Record<string, string> = {
  CARD: "card number",
  GOV_ID: "ID number",
  IBAN: "IBAN",
  IP: "IP address",
  URL: "link",
  DATE_OF_BIRTH: "date of birth",
};

export function split(text: string): Segment[] {
  const segments: Segment[] = [];
  let end = 0;
  for (const match of text.matchAll(TOKEN)) {
    const [token, type = "", n = ""] = match;
    if (match.index > end) segments.push({ text: text.slice(end, match.index) });
    segments.push({ token, label: `${LABELS[type] ?? type.toLowerCase().replaceAll("_", " ")} ${n}` });
    end = match.index + token.length;
  }
  if (end < text.length) segments.push({ text: text.slice(end) });
  return segments;
}

/**
 * Finds the real value of each token by walking both texts, which differ only there. If they do not line
 * up, the revealed text is shown as it is.
 */
export function pair(sealed: string, revealed: string): Segment[] {
  const segments = split(sealed);
  let at = 0;
  const paired: Segment[] = [];
  for (const [i, segment] of segments.entries()) {
    if ("text" in segment) {
      if (!revealed.startsWith(segment.text, at)) return [{ text: revealed }];
      at += segment.text.length;
      paired.push(segment);
      continue;
    }
    const next = segments[i + 1];
    if (next && !("text" in next)) return [{ text: revealed }];
    const end = next ? revealed.indexOf(next.text, at) : revealed.length;
    if (end < 0) return [{ text: revealed }];
    const value = revealed.slice(at, end);
    paired.push(value === segment.token ? segment : { ...segment, value });
    at = end;
  }
  return at === revealed.length ? paired : [{ text: revealed }];
}
