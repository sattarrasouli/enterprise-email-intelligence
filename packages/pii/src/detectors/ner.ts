import type { Detection } from "@eei/core";
import type { Detector } from "../detector.js";
import { alignTokens, type NerToken } from "./align.js";
import { chunkText } from "./chunk.js";

export const DEFAULT_NER_MODEL = "Xenova/distilbert-base-multilingual-cased-ner-hrl";

export type NerOptions = {
  model?: string;
  cacheDir?: string;
  classify?: (text: string) => Promise<NerToken[]>;
};

type RawToken = { entity?: string | undefined; entity_group?: string | undefined; word: string; score: number };

function makeTransformersClassifier(model: string, cacheDir: string | undefined) {
  let pending: Promise<(text: string) => Promise<NerToken[]>> | null = null;

  const create = async () => {
    const { pipeline } = await import("@huggingface/transformers");
    const pipe = await pipeline("token-classification", model, {
      dtype: "q8",
      ...(cacheDir ? { cache_dir: cacheDir } : {}),
    });
    return async (text: string): Promise<NerToken[]> => {
      const out = (await pipe(text)) as RawToken[];
      return out.map((t) => ({ entity: t.entity ?? t.entity_group ?? "", word: t.word, score: t.score }));
    };
  };

  return async (text: string): Promise<NerToken[]> => {
    if (!pending) {
      pending = create().catch((err: unknown) => {
        pending = null; // allow a later call to retry
        throw err;
      });
    }
    return (await pending)(text);
  };
}

function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

export function createNerDetector(opts: NerOptions = {}): Detector {
  const classify =
    opts.classify ??
    makeTransformersClassifier(opts.model ?? DEFAULT_NER_MODEL, opts.cacheDir ?? process.env.EEI_MODEL_CACHE);

  return {
    name: "ner",
    async detect(text, signal) {
      if (signal.aborted) throw abortError();
      const seen = new Set<string>();
      const out: Detection[] = [];
      for (const chunk of chunkText(text)) {
        if (signal.aborted) throw abortError();
        const tokens = await classify(chunk.text);
        for (const d of alignTokens(chunk.text, tokens)) {
          const abs = { ...d, start: d.start + chunk.offset, end: d.end + chunk.offset };
          const key = `${abs.start}:${abs.end}:${abs.type}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push(abs);
        }
      }
      return out;
    },
  };
}
