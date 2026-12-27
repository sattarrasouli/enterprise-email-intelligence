import type { Detection } from "@eei/core";
import type { Detector } from "../detector.js";
import { alignTokens, type NerToken } from "./align.js";
import { chunkText, fitChunkToTokens } from "./chunk.js";
import { completeNames, relabelNames } from "./names.js";

export const DEFAULT_NER_MODEL = "Xenova/distilbert-base-multilingual-cased-ner-hrl";

/** The model reads 512 tokens; the rest is truncated. Keep a little headroom. */
export const MAX_NER_TOKENS = 510;

export type NerOptions = {
  model?: string;
  cacheDir?: string;
  classify?: (text: string) => Promise<NerToken[]>;
  /**
   * Token count of `text` including special tokens. Defaults to the model tokenizer. With a custom
   * `classify` and no `countTokens`, chunks are sized by characters only.
   */
  countTokens?: (text: string) => Promise<number>;
};

type RawToken = { index?: number | undefined; entity?: string | undefined; entity_group?: string | undefined; word: string; score: number };

type Backend = {
  classify: (text: string) => Promise<NerToken[]>;
  countTokens: (text: string) => Promise<number>;
};

function makeTransformersBackend(model: string, cacheDir: string | undefined): Backend {
  let pending: Promise<{ classify: Backend["classify"]; count: (text: string) => number }> | null = null;

  const create = async () => {
    const { pipeline } = await import("@huggingface/transformers");
    const pipe = await pipeline("token-classification", model, {
      dtype: "q8",
      ...(cacheDir ? { cache_dir: cacheDir } : {}),
    });
    return {
      classify: async (text: string): Promise<NerToken[]> => {
        // Tokens outside any entity are needed too: alignTokens follows them through the text.
        const out = (await pipe(text, { ignore_labels: [] })) as RawToken[];
        return out.map((t) => ({
          entity: t.entity ?? t.entity_group ?? "",
          word: t.word,
          score: t.score,
          ...(t.index === undefined ? {} : { index: t.index }),
        }));
      },
      count: (text: string): number => pipe.tokenizer.encode(text).length,
    };
  };

  const load = () => {
    if (!pending) {
      pending = create().catch((err: unknown) => {
        pending = null; // allow a later call to retry
        throw err;
      });
    }
    return pending;
  };

  return {
    classify: async (text) => (await load()).classify(text),
    countTokens: async (text) => (await load()).count(text),
  };
}

function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

export function createNerDetector(opts: NerOptions = {}): Detector {
  const backend = makeTransformersBackend(opts.model ?? DEFAULT_NER_MODEL, opts.cacheDir ?? process.env.EEI_MODEL_CACHE);
  const classify = opts.classify ?? backend.classify;
  const countTokens = opts.countTokens ?? (opts.classify ? undefined : backend.countTokens);

  return {
    name: "ner",
    async detect(text, signal) {
      if (signal.aborted) throw abortError();
      const seen = new Set<string>();
      const out: Detection[] = [];
      // Char chunks first; any chunk over the token limit is re-split so the model never truncates.
      for (const chunk of chunkText(text)) {
        if (signal.aborted) throw abortError();
        const pieces = countTokens ? await fitChunkToTokens(chunk, countTokens, MAX_NER_TOKENS) : [chunk];
        for (const piece of pieces) {
          if (signal.aborted) throw abortError();
          const tokens = await classify(piece.text);
          for (const d of alignTokens(piece.text, tokens)) {
            const abs = { ...d, start: d.start + piece.offset, end: d.end + piece.offset };
            const key = `${abs.start}:${abs.end}:${abs.type}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(abs);
          }
        }
      }
      return completeNames(text, await relabelNames(text, out, classify, signal));
    },
  };
}
