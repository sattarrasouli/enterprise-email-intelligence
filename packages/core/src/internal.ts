import type { SanitizedText } from "./sanitized.js";

/** Restricted: only @eei/pii (and tests) may import this module. */
export function markSanitized(s: string): SanitizedText {
  return s as SanitizedText;
}
