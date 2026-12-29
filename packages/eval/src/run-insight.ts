import { mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ConfigError, loadConfig } from "@eei/core";
import { analyzeEmail, createRegistry, StructuredOutputError } from "@eei/llm";
import { createNerDetector, createPatternDetector, createSanitizer, ThreadTokens } from "@eei/pii";
import { fillTemplate } from "./corpus/generate.js";
import { makeRng } from "./corpus/rng.js";
import type { Lang } from "./corpus/schema.js";
import { insightCases } from "./insight/cases.js";
import { formatComparison, insightMisses, type InsightResult, type ModelResult, scoreInsights } from "./insight/score.js";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const REPORTS_DIR = fileURLToPath(new URL("../reports/", import.meta.url));
const SEED = 1;

/** Runs every labelled email through each model. All of them are invented, so any model may see them. */
async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { models: { type: "string" } }, strict: true });
  const config = loadConfig(process.env);
  const names = (values.models ?? config.llm.analyze ?? "").split(",").map((m) => m.trim()).filter(Boolean);
  if (names.length === 0) {
    console.error("error: name the models with --models provider:model,provider:model or set LLM_ANALYZE");
    return 2;
  }
  const registry = createRegistry(config);
  const models = names.map((name) => registry.resolve(name));

  const cache = process.env.EEI_MODEL_CACHE;
  const cacheDir = cache && (isAbsolute(cache) ? cache : resolve(REPO_ROOT, cache));
  const { level, defaultPhoneCountry, detectorTimeoutMs } = config.pii;
  // Without the contextual model, so that only the analyzing model makes a difference between runs.
  const sanitizer = createSanitizer(
    [createPatternDetector({ defaultPhoneCountry }), createNerDetector(cacheDir ? { cacheDir } : {})],
    { level, detectorTimeoutMs, defaultPhoneCountry, orgDomains: [], allowlist: [] },
  );
  const rng = makeRng(SEED);
  const emails = [];
  for (const c of insightCases) {
    const { email } = fillTemplate(c.email, { rng, lang: c.lang, seed: SEED, id: c.id });
    const result = await sanitizer.sanitize(email.raw, new ThreadTokens());
    if (!result.ok) throw new Error("a labelled email could not be sanitized");
    emails.push({ case: c, email: result.email });
  }

  const results: ModelResult[] = [];
  for (const model of models) {
    const price = Object.hasOwn(config.llm.prices, model.id) ? config.llm.prices[model.id] : undefined;
    const answers: InsightResult[] = [];
    for (const { case: c, email } of emails) {
      let costUsd: number | null = price ? 0 : null;
      const startedAt = performance.now();
      const output = await analyzeEmail(
        model,
        { ...email, receivedAt: new Date(email.receivedAt), fromOwner: false },
        [],
        {
          signal: AbortSignal.timeout(config.llm.timeoutMs),
          onUsage: (u) => {
            if (price) costUsd = (costUsd ?? 0) + (u.inputTokens * price.input + u.outputTokens * price.output) / 1e6;
          },
        },
      ).catch((error: unknown) => {
        if (error instanceof StructuredOutputError) return null;
        throw error;
      });
      answers.push({ case: c, output, latencyMs: performance.now() - startedAt, costUsd });
      process.stderr.write(".");
    }
    process.stderr.write(` ${model.id}\n`);
    const of = (lang: Lang) => scoreInsights(answers.filter((a) => a.case.lang === lang));
    results.push({ model: model.id, locality: model.locality, byLang: { en: of("en"), it: of("it") } });
  }

  const createdAt = new Date().toISOString();
  const misses = insightMisses(results);
  mkdirSync(REPORTS_DIR, { recursive: true });
  const path = join(REPORTS_DIR, `insight-${createdAt.replace(/:/g, "-")}.json`);
  writeFileSync(path, `${JSON.stringify({ createdAt, results, misses }, null, 2)}\n`);
  console.log(formatComparison(results));
  console.log(`report: ${path}`);
  console.log(misses.length === 0 ? "PASS" : `FAIL ${misses.join("; ")}`);
  return misses.length === 0 ? 0 : 1;
}

main(process.argv.slice(2)).then(
  (code) => (process.exitCode = code),
  (error: unknown) => {
    // Provider errors can quote keys and requests.
    const kind = error instanceof ConfigError ? error.message : error instanceof Error ? error.name : "unknown failure";
    console.error(`error: ${kind}. Is the model reachable, and its key set?`);
    process.exitCode = 2;
  },
);
