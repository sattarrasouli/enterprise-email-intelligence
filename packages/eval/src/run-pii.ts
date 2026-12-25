import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ConfigError, loadConfig } from "@eei/core";
import { createRegistry } from "@eei/llm";
import {
  createContextualDetector,
  createNerDetector,
  createPatternDetector,
  createSanitizer,
  DEFAULT_NER_MODEL,
  ThreadTokens,
  type Detector,
  type SanitizeResult,
} from "@eei/pii";
import { z } from "zod";
import { generateCorpus } from "./corpus/generate.js";
import type { CorpusEmail } from "./corpus/schema.js";
import { buildReport, formatTable, reportFileName, type DetectorName, type EvalConfig } from "./report.js";
import { decideGate } from "./gate.js";
import { scorePii } from "./score.js";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const REPORTS_DIR = fileURLToPath(new URL("../reports/", import.meta.url));
const DEFAULT_PHONE_COUNTRY = "IT";
/** Synthetic probe text; it is never logged. */
const PROBE = "Please call Mario Rossi in Milano at +39 02 1234 5678.";

class UsageError extends Error {}

const csv = <T extends string>(values: readonly [T, ...T[]]) =>
  z
    .string()
    .transform((s) => [...new Set(s.split(",").map((x) => x.trim()).filter((x) => x.length > 0))])
    .pipe(z.array(z.enum(values)).min(1));

const ArgsSchema = z.object({
  langs: csv(["en", "it"]).default(["en", "it"]),
  "per-lang": z.coerce.number().int().positive().default(200),
  seed: z.coerce.number().int().default(1),
  detectors: csv(["patterns", "ner", "llm"]),
  classes: csv(["direct", "quasi", "special"]).default(["direct", "quasi", "special"]),
});

const EnvSchema = z.object({
  PII_LEVEL: z.enum(["standard", "strict"]).default("standard"),
  EEI_MODEL_CACHE: z.string().min(1).optional(),
  PII_DETECTOR_TIMEOUT_MS: z.coerce.number().int().positive().default(20000),
});

function parseCli(argv: string[]) {
  let values: Record<string, unknown>;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        langs: { type: "string" },
        "per-lang": { type: "string" },
        seed: { type: "string" },
        detectors: { type: "string" },
        classes: { type: "string" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    throw new UsageError("unknown or malformed arguments");
  }
  const args = ArgsSchema.safeParse(values);
  if (!args.success) throw new UsageError(`invalid arguments: ${[...new Set(args.error.issues.map((i) => String(i.path[0])))].join(", ")}`);
  const env = EnvSchema.safeParse(Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== "")));
  if (!env.success) throw new UsageError(`invalid environment: ${[...new Set(env.error.issues.map((i) => String(i.path[0])))].join(", ")}`);
  return { args: args.data, env: env.data };
}

function gitSha(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return "unknown";
  }
}

/** Builds the requested detectors. App config is loaded only when the `llm` detector is requested. */
function buildDetectors(names: DetectorName[], modelCache: string | undefined) {
  const detectors: Detector[] = [];
  let llm: { id: string; baseURL: string } | null = null;
  for (const name of names) {
    if (name === "patterns") detectors.push(createPatternDetector({ defaultPhoneCountry: DEFAULT_PHONE_COUNTRY }));
    if (name === "ner") {
      const cacheDir = modelCache === undefined ? undefined : isAbsolute(modelCache) ? modelCache : resolve(REPO_ROOT, modelCache);
      detectors.push(createNerDetector(cacheDir === undefined ? {} : { cacheDir }));
    }
    if (name === "llm") {
      const config = loadConfig(process.env);
      const registry = createRegistry(config);
      registry.assertSanitizeIsLocal();
      detectors.push(createContextualDetector(registry.resolveLocal(config.llm.sanitize)));
      llm = { id: config.llm.sanitize, baseURL: config.ollama.baseURL };
    }
  }
  return { detectors, llm };
}

/** Rejects with a TimeoutError once `signal` fires, even if the detector ignores it. */
function withTimeout<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const timedOut = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("probe timed out", "TimeoutError")), { once: true });
  });
  return Promise.race([work, timedOut]);
}

/** Runs every detector once outside the sanitizer, so a broken model aborts the run instead of failing every email closed. */
async function probe(detectors: Detector[], llm: { id: string; baseURL: string } | null, timeoutMs: number): Promise<void> {
  for (const d of detectors) {
    try {
      const signal = AbortSignal.timeout(timeoutMs);
      await withTimeout(d.detect(PROBE, signal), signal);
    } catch (err) {
      const kind = err instanceof Error ? err.name : typeof err;
      const hint =
        d.name === "contextual" && llm
          ? ` Is the local model ${llm.id} reachable (Ollama at ${llm.baseURL} running, model pulled)?`
          : d.name === "ner"
            ? " Could the NER model be loaded (check EEI_MODEL_CACHE and network)?"
            : "";
      throw new UsageError(`detector "${d.name}" failed its startup probe (${kind}).${hint}`);
    }
  }
}

async function main(argv: string[]): Promise<number> {
  const { args, env } = parseCli(argv);
  const { detectors, llm } = buildDetectors(args.detectors, env.EEI_MODEL_CACHE);
  await probe(detectors, llm, env.PII_DETECTOR_TIMEOUT_MS);

  const sanitizer = createSanitizer(detectors, {
    level: env.PII_LEVEL,
    detectorTimeoutMs: env.PII_DETECTOR_TIMEOUT_MS,
    defaultPhoneCountry: DEFAULT_PHONE_COUNTRY,
    orgDomains: [],
    allowlist: [],
  });

  const corpus = generateCorpus({ seed: args.seed, perLang: args["per-lang"], langs: args.langs });
  const threads = new Map<string, ThreadTokens>();
  const items: { email: CorpusEmail; result: SanitizeResult }[] = [];
  for (const [i, email] of corpus.entries()) {
    let tokens = threads.get(email.raw.threadId);
    if (!tokens) threads.set(email.raw.threadId, (tokens = new ThreadTokens()));
    items.push({ email, result: await sanitizer.sanitize(email.raw, tokens) });
    if ((i + 1) % 50 === 0) process.stderr.write(`sanitized ${i + 1}/${corpus.length}\n`);
  }

  const score = scorePii(items);
  const targets = decideGate(score, args.classes);
  const config: EvalConfig = {
    langs: args.langs,
    perLang: args["per-lang"],
    seed: args.seed,
    detectors: args.detectors,
    classes: args.classes,
    level: env.PII_LEVEL,
    models: { ner: args.detectors.includes("ner") ? DEFAULT_NER_MODEL : null, llm: llm?.id ?? null },
  };
  const createdAt = new Date();
  const report = buildReport({ score, config, targets, gitSha: gitSha(), createdAt });
  mkdirSync(REPORTS_DIR, { recursive: true });
  const path = join(REPORTS_DIR, reportFileName(createdAt));
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);

  console.log(formatTable(score, args.classes));
  const failed = score.en.failedClosed + score.it.failedClosed;
  if (failed > 0) console.log(`note: ${failed} email(s) failed closed; their gold spans count as caught in recall`);
  console.log(`report: ${path}`);
  if (!targets.pass) {
    console.log(`FAIL gate missed: ${targets.misses.join("; ")}`);
    return 1;
  }
  console.log(`PASS targets met for ${args.classes.join(", ")} and precision; no detector errors; tripwires within 1%`);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    if (err instanceof UsageError) console.error(`error: ${err.message}`);
    else if (err instanceof ConfigError) console.error(`error: ${err.message} (needed by the llm detector)`);
    else console.error(`error: ${err instanceof Error ? `${err.name}: ${err.message}` : "unknown failure"}`);
    process.exitCode = 2;
  },
);
