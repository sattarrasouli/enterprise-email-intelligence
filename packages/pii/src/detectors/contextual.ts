import type { Detection } from "@eei/core";
import { generateLocal, type LocalModel } from "@eei/llm";
import type { Detector } from "../detector.js";
import { contextualChunks } from "./chunk.js";
import { buildContextualPrompt, CONTEXTUAL_SYSTEM, contextualSchema } from "./contextual-prompt.js";

const SCORE = 0.8;
const MIN_QUOTE = 2;

function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

function occurrences(haystack: string, needle: string): number[] {
  const out: number[] = [];
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length)) out.push(i);
  return out;
}

/** Every exact occurrence, or every case-insensitive one if there is no exact match. */
function findQuote(text: string, lower: string, quote: string): number[] {
  const exact = occurrences(text, quote);
  return exact.length > 0 ? exact : occurrences(lower, quote.toLowerCase());
}

export function createContextualDetector(model: LocalModel): Detector {
  return {
    name: "contextual",
    async detect(text, signal) {
      if (signal.aborted) throw abortError();
      const seen = new Set<string>();
      const out: Detection[] = [];
      for (const chunk of contextualChunks(text)) {
        if (signal.aborted) throw abortError();
        const { items } = await generateLocal(
          model,
          contextualSchema,
          CONTEXTUAL_SYSTEM,
          buildContextualPrompt(chunk.text),
          signal,
        );
        const lower = chunk.text.toLowerCase();
        for (const { quote, type } of items) {
          if (quote.length < MIN_QUOTE) continue;
          // toLowerCase can change length for some characters; skip case-insensitive hits then.
          const starts = findQuote(chunk.text, lower.length === chunk.text.length ? lower : "", quote);
          for (const s of starts) {
            const start = s + chunk.offset;
            const end = start + quote.length;
            const key = `${start}:${end}:${type}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ start, end, type, source: "llm", score: SCORE });
          }
        }
      }
      return out;
    },
  };
}
