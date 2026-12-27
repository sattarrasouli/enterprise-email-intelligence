import type { SanitizedText } from "@eei/core";
import { markSanitized } from "@eei/core/internal";
import { detectDirectPatterns } from "./detectors/patterns.js";
import { mergeDetections } from "./merge.js";

/**
 * Text a model wrote about sanitized text. It can hold nothing personal from the email, but a model can make
 * up a phone number or an address, so whatever looks like one is taken out.
 */
export function checkGenerated(text: string, defaultPhoneCountry: string): SanitizedText {
  const clean = text.replaceAll("\0", "");
  let out = "";
  let cursor = 0;
  for (const d of mergeDetections(detectDirectPatterns(clean, defaultPhoneCountry))) {
    out += `${clean.slice(cursor, d.start)}[removed]`;
    cursor = d.end;
  }
  return markSanitized(out + clean.slice(cursor));
}
