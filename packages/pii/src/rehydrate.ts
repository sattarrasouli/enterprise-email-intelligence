import type { ThreadTokens } from "./tokens.js";

/**
 * Restores real values for exact `[TYPE_N]` tokens present in the map. Single pass, so a value that
 * itself looks like a token is never re-expanded. Only for drafts into the mailbox owner's own Gmail.
 */
export function rehydrate(text: string, t: ThreadTokens): string {
  const values = new Map(t.entries().map((e) => [e.token, e.value]));
  return text.replace(/\[([A-Z_]+)_(\d+)\]/g, (match) => values.get(match) ?? match);
}
