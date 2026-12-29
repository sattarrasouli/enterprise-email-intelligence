import type { EntityType, SanitizedText } from "@eei/core";
import { markSanitized } from "@eei/core/internal";
import type { ThreadTokens } from "./tokens.js";

const TOKEN_RE = /\[([A-Z_]+)_(\d+)\]/g;

/**
 * Restores real values for exact `[TYPE_N]` tokens present in the map. Single pass, so a value that
 * itself looks like a token is never re-expanded. Only for the mailbox owner. Tokens of the types in
 * `except` stay as they are.
 */
export function rehydrate(text: string, t: ThreadTokens, except: readonly EntityType[] = []): string {
  const values = new Map(
    t
      .entries()
      .filter((e) => !except.includes(e.type))
      .map((e) => [e.token, e.value]),
  );
  return text.replace(TOKEN_RE, (match) => values.get(match) ?? match);
}

/**
 * Moves text from one thread's tokens to another set, so that texts of several threads can stand next to
 * each other: `[PERSON_1]` means somebody else in every thread. A token without a value becomes `[…]`.
 */
export function retoken(text: SanitizedText, from: ThreadTokens, to: ThreadTokens): SanitizedText {
  const entries = new Map(from.entries().map((e) => [e.token, e]));
  return markSanitized(
    text.replace(TOKEN_RE, (match) => {
      const entry = entries.get(match);
      return entry ? to.tokenFor(entry.type, entry.value) : "[…]";
    }),
  );
}
