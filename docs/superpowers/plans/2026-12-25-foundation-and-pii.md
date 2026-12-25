# Foundation + PII Sanitizer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A TypeScript monorepo with CI, shared types and config, a minimal model layer that enforces "local only" for PII detection, the full PII sanitizer (`packages/pii`), and a synthetic-corpus eval that measures it.

**Architecture:** pnpm + Turborepo workspace. `@eei/core` holds the domain types, including the `SanitizedText` brand. `@eei/llm` resolves `provider:model` IDs to Vercel AI SDK models and tags each as local or cloud. `@eei/pii` chains three detectors (patterns, then NER, then a contextual local LLM), merges their spans, then tokenizes or generalizes them, runs a tripwire check and fails closed. `@eei/eval` generates seeded synthetic emails with gold spans and scores the sanitizer.

**Tech Stack:**
- Node 24 LTS, TypeScript (strict), pnpm, Turborepo, tsup, tsx, Vitest, ESLint + typescript-eslint.
- Zod, `ai` (Vercel AI SDK), `@ai-sdk/deepseek`, `@ai-sdk/openai-compatible`, `ollama-ai-provider-v2`.
- `@huggingface/transformers`, `libphonenumber-js`, `ibantools`, `node:crypto`.

**Spec:** `docs/superpowers/specs/2026-12-25-email-intelligence-design.md` (sections 3, 4, 6.2, 6.3, 6.8, 7 phases 0–1, 8a)

## Global Constraints

- TypeScript everywhere, `"type": "module"`, ESM only. Root `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `module`/`moduleResolution` `NodeNext`, `target` `ES2023`.
- Package names: `@eei/core`, `@eei/llm`, `@eei/pii`, `@eei/eval`. Each package's `exports` has `types: ./src/index.ts` and `default: ./dist/index.js`. In `turbo.json`, `test` and `typecheck` depend on `^build`.
- Files stay under 500 lines. Validate all external input with Zod. No secrets in code, and nothing is read from `.env` at import time.
- PII detection runs locally only. `LLM_SANITIZE` must resolve to a local model, or startup fails.
- Raw text never goes into logs, thrown error messages or eval reports. Errors carry counts and types, never values.
- Fail closed. If any detector errors or times out, or the tripwire fires, `sanitize` returns `{ ok: false }` and no sanitized text.
- Languages: English and Italian. Eval targets apply per language:
  - direct-identifier recall ≥ 0.99;
  - quasi and special recall ≥ 0.95;
  - precision ≥ 0.85.
- Commits: work on branch `<TICKET>-foundation-and-pii`. Subject `<TICKET>: <subject>`, with `<TICKET>` taken from the branch name. Short messages, no `Co-Authored-By`.
- The synthetic corpus contains no real personal data. Name lists are invented or taken from public-domain common-name lists.

## Review Focus

1. **PII in quoted replies and signatures**, e.g. `On Mon, Marco Rossi <marco@x.it> wrote:` or a signature block with a phone number. Every value must be tokenized, and header names must be tokenized wherever they appear in the body. Pinned in Task 10.
2. **Accented and apostrophe names** (`Niccolò D'Angelo`, `Ludovica Dell'Acqua`) must align and be fully replaced, with no leftover fragment like `colò`. Pinned in Task 6.
3. **Long emails beyond the NER model's input limit.** PII at character 9,000 of a 10,000-char email must still be found, because silent truncation would leak it. Pinned in Task 6 (chunking).
4. **Ollama down or slow.** `sanitize` must return `{ ok: false, reason: "detector_failed" | "detector_timeout" }` and never partially sanitized text. Pinned in Task 10.
5. **The same person written differently** in one thread (`Marco Rossi`, `marco rossi`, `MARCO ROSSI`) must get the same token. A first name on its own may get its own token but must never leak. Pinned in Task 9.

---

### Task 1: Monorepo scaffold and CI

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `eslint.config.js`, `.gitignore`, `.nvmrc` (`24`), `.env.example`, `.github/workflows/ci.yml`
- Create: `packages/core/package.json`, `packages/core/tsconfig.json`, `packages/core/tsup.config.ts`, `packages/core/src/index.ts`
- Test: `packages/core/src/index.test.ts`

**Interfaces:**
- Produces:
  - Root scripts `build`, `test`, `lint`, `typecheck`, `eval:pii`, `eval:pii:ci`, all run via `turbo run`.
  - The package template that Tasks 4, 5 and 12 copy for `llm`, `pii` and `eval`.

- [ ] **Step 1: Write the failing smoke test**

```ts
import { describe, it, expect } from "vitest";
import { VERSION } from "./index.js";
describe("core", () => { it("exports VERSION", () => { expect(VERSION).toBe("0.1.0"); }); });
```

- [ ] **Step 2: Run it** — `pnpm install && pnpm test`. Expected: FAIL, `VERSION` not exported.
- [ ] **Step 3: Add the root config files listed above and `export const VERSION = "0.1.0"`.**
  - `.gitignore` covers `node_modules`, `dist`, `.turbo`, `.env`, `.cache/`, `packages/eval/reports/`.
  - The CI workflow has two jobs:
    - `check`: checkout, `pnpm/action-setup`, `setup-node` with Node 24 and pnpm cache, `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint`, `pnpm test`.
    - `eval`: needs `check`. Restores `actions/cache` for `.cache/models` and runs `pnpm eval:pii:ci` with `RUN_MODEL_TESTS=1` and `EEI_MODEL_CACHE=.cache/models`. Task 13 fills in the command.
- [ ] **Step 4: Run** `pnpm test && pnpm typecheck && pnpm lint`. Expected: all pass.
- [ ] **Step 5: Commit** — `git commit -m "<TICKET>: scaffold monorepo and CI"`

### Task 2: Core domain types and the `SanitizedText` brand

**Files:**
- Create: `packages/core/src/sanitized.ts`, `packages/core/src/internal.ts`, `packages/core/src/email.ts`, `packages/core/src/pii.ts`
- Modify: `packages/core/src/index.ts`, `packages/core/package.json` (add subpath export `./internal`), `eslint.config.js`
- Test: `packages/core/src/email.test.ts`, `packages/core/src/sanitized.test-d.ts`

**Interfaces:**
- Produces, from `sanitized.ts`:
  - `type SanitizedText = string & { readonly [sanitizedBrand]: true }`, where `declare const sanitizedBrand: unique symbol`.
- Produces, from `internal.ts` (`@eei/core/internal`):
  - `markSanitized(s: string): SanitizedText`
  - An ESLint `no-restricted-imports` rule bans `@eei/core/internal` everywhere except `packages/pii/**` and `**/*.test.ts`.
- Produces, from `email.ts`:
  - `AddressSchema` = `{ name?: string; email: string }`.
  - `RawEmailSchema` = `{ mailboxId, messageId, threadId: string; from: Address; to: Address[]; cc: Address[]; subject: string; text: string; receivedAt: string /* ISO */; labels: string[] }`.
  - `type RawEmail`.
  - `type SanitizedAddress = { display: SanitizedText; domain: string; internal: boolean }`.
  - `type SanitizedEmail = { mailboxId, messageId, threadId: string; from: SanitizedAddress; to: SanitizedAddress[]; cc: SanitizedAddress[]; subject: SanitizedText; text: SanitizedText; receivedAt: string; labels: string[] }`.
- Produces, from `pii.ts`:
  - `type PiiClass = "direct" | "quasi" | "special"`.
  - `ENTITY_TYPES`, a const array: `PERSON EMAIL PHONE ADDRESS IBAN CARD GOV_ID ACCOUNT IP URL DATE_OF_BIRTH LOCATION AGE JOB_TITLE EMPLOYER NATIONALITY HEALTH RELIGION ETHNICITY SEXUAL_ORIENTATION POLITICAL UNION BIOMETRIC ORG`, and `type EntityType`.
  - `classOf(t: EntityType): PiiClass | null`:
    - direct: `PERSON` to `DATE_OF_BIRTH`;
    - quasi: `LOCATION`, `AGE`, `JOB_TITLE`, `EMPLOYER`, `NATIONALITY`;
    - special: `HEALTH` to `BIOMETRIC`;
    - `ORG` returns `null` (not PII).
  - `type Detection = { start: number; end: number; type: EntityType; source: "pattern" | "ner" | "llm" | "header"; score: number }`.

- [ ] **Step 1: Write failing tests**

```ts
// email.test.ts
it("rejects a RawEmail without messageId", () => {
  expect(RawEmailSchema.safeParse({ ...validRaw, messageId: undefined }).success).toBe(false);
});
it("classOf maps types to classes", () => {
  expect(classOf("PERSON")).toBe("direct"); expect(classOf("AGE")).toBe("quasi");
  expect(classOf("HEALTH")).toBe("special"); expect(classOf("ORG")).toBeNull();
});
// sanitized.test-d.ts (vitest typecheck)
// @ts-expect-error plain string is not SanitizedText
const s: SanitizedText = "hello";
expectTypeOf(markSanitized("x")).toEqualTypeOf<SanitizedText>();
```

- [ ] **Step 2: Run** `pnpm --filter @eei/core test` (with `typecheck: { enabled: true }` in the Vitest config). Expected: FAIL.
- [ ] **Step 3: Implement the files above.**
- [ ] **Step 4: Run tests and lint.** Expected: PASS. Then add a throwaway import of `@eei/core/internal` in `packages/core/src/index.ts`: `pnpm lint` must fail. Remove it.
- [ ] **Step 5: Commit** — `"<TICKET>: add core email and PII types with SanitizedText brand"`

### Task 3: Config schema

**Files:**
- Create: `packages/core/src/config.ts`
- Test: `packages/core/src/config.test.ts`

**Interfaces:**
- Produces: `loadConfig(env: Record<string, string | undefined>): AppConfig`. It throws `ConfigError`, whose message lists every invalid key.

  `AppConfig` fields:

  | Env var | Field | Rule / default |
  |---|---|---|
  | `LLM_SANITIZE` | `llm.sanitize` | required, `provider:model` |
  | `LLM_ANALYZE`, `LLM_DRAFT` | `llm.analyze`, `llm.draft` | optional |
  | `OLLAMA_BASE_URL` | `ollama.baseURL` | default `http://localhost:11434` |
  | `DEEPSEEK_API_KEY` | `deepseek.apiKey` | required if any task uses `deepseek:` |
  | `COMPAT_PROVIDERS` | `compat` | JSON array of `{ name, baseURL, apiKeyEnv?, locality: "local" \| "cloud" }`, default `[]` |
  | `VAULT_MASTER_KEY` | `vault.masterKey: Buffer` | base64, exactly 32 bytes |
  | `PII_LEVEL` | `pii.level` | `standard` \| `strict`, default `standard` |
  | `PII_DETECTOR_TIMEOUT_MS` | `pii.detectorTimeoutMs` | default `20000` |
  | `PII_DEFAULT_PHONE_COUNTRY` | `pii.defaultPhoneCountry` | default `IT` |
  | `ORG_DOMAINS` | `pii.orgDomains: string[]` | comma list, lower-cased |
  | `PII_ALLOWLIST` | `pii.allowlist: string[]` | comma list |

  The local-only rule for `llm.sanitize` is enforced in Task 4, not here.

- [ ] **Step 1: Write failing tests**
  - Valid env parses, and defaults are applied.
  - A missing `LLM_SANITIZE` throws a `ConfigError` mentioning `LLM_SANITIZE`.
  - `VAULT_MASTER_KEY` of 16 bytes throws.
  - `LLM_ANALYZE=deepseek:deepseek-flash` without `DEEPSEEK_API_KEY` throws.
  - `ORG_DOMAINS=" Acme.com ,x.it"` becomes `["acme.com", "x.it"]`.
- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement with Zod.** Update `.env.example` with every key, including `LLM_SANITIZE=ollama:llama3.2:3b`.
- [ ] **Step 4: Run** — expected PASS.
- [ ] **Step 5: Commit** — `"<TICKET>: add validated app config"`

### Task 4: Minimal model layer with locality (`@eei/llm`)

**Files:**
- Create: `packages/llm/` (package template), `src/model-id.ts`, `src/locality.ts`, `src/registry.ts`, `src/structured.ts`, `src/index.ts`
- Test: `src/model-id.test.ts`, `src/locality.test.ts`, `src/registry.test.ts`, `src/structured.test.ts`

**Interfaces:**
- Consumes: `AppConfig` (Task 3), `SanitizedText` (Task 2).
- Produces:
  - `parseModelId(id: string): { provider: "deepseek" | "ollama" | "compat"; name?: string; model: string }`.
    - Split on the first colon, so `ollama:llama3.2:3b` has model `llama3.2:3b`.
    - For `compat:<name>:<model>`, split on the second colon too.
    - Anything else throws.
  - `isLocalURL(url: string): boolean`. True for a loopback host, an RFC 1918 or `fc00::/7` address, or a host with no dots (a docker service name).
  - `createRegistry(config: AppConfig): ModelRegistry`, which has:
    - `resolve(id): ResolvedModel`;
    - `resolveLocal(id): LocalModel`, which throws `LocalityError("<id> is a cloud model")`;
    - `assertSanitizeIsLocal(): void`.
  - Types:
    - `ResolvedModel = { id: string; locality: "local" | "cloud"; model: LanguageModel }`;
    - `LocalModel = ResolvedModel & { locality: "local"; readonly [localBrand]: true }`.
  - Locality per provider:
    - `deepseek` is always cloud;
    - `ollama` is local if `isLocalURL(config.ollama.baseURL)`, otherwise cloud;
    - `compat` uses the declared `locality`.
  - `generateLocal<T>(m: LocalModel, schema: z.ZodType<T>, system: string, prompt: string, signal?: AbortSignal): Promise<T>`
  - `generateSafe<T>(m: ResolvedModel, schema: z.ZodType<T>, system: string, prompt: SanitizedText, signal?: AbortSignal): Promise<T>`
  - Both use `generateText` with `Output.object({ schema })`. They retry once on a schema or parse failure, then throw `StructuredOutputError` (no model text in its message).

- [ ] **Step 1: Write failing tests**

```ts
expect(parseModelId("ollama:llama3.2:3b")).toEqual({ provider: "ollama", model: "llama3.2:3b" });
expect(parseModelId("compat:vllm:qwen-7b")).toEqual({ provider: "compat", name: "vllm", model: "qwen-7b" });
expect(() => parseModelId("gpt")).toThrow();
expect(isLocalURL("http://localhost:11434")).toBe(true);
expect(isLocalURL("http://ollama:11434")).toBe(true);
expect(isLocalURL("http://10.1.2.3")).toBe(true);
expect(isLocalURL("https://api.ollama.com")).toBe(false);
expect(() => createRegistry(cfg({ LLM_SANITIZE: "deepseek:deepseek-flash" })).assertSanitizeIsLocal()).toThrow(LocalityError);
expect(() => createRegistry(cfg({ OLLAMA_BASE_URL: "https://api.ollama.com" })).resolveLocal("ollama:llama3.2:3b")).toThrow(LocalityError);
// structured.test.ts — uses the AI SDK mock language model from `ai/test`
it("retries once on invalid JSON then succeeds", ...);       // mock returns "{bad", then valid → resolves, 2 calls
it("throws StructuredOutputError after two failures", ...);  // message contains no model output
// type test
// @ts-expect-error raw string not allowed for cloud-safe generation
generateSafe(m, schema, "sys", "raw text");
```

- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement.** Build providers with `@ai-sdk/deepseek`, `ollama-ai-provider-v2` (`createOllama({ baseURL })`) and `@ai-sdk/openai-compatible` (`createOpenAICompatible`). Check the current AI SDK docs for the exact provider and mock API names.
- [ ] **Step 4: Run** — expected PASS.
- [ ] **Step 5: Commit** — `"<TICKET>: add model registry with local/cloud enforcement"`

### Task 5: Pattern detector

**Files:**
- Create: `packages/pii/` (package template), `src/detector.ts`, `src/detectors/patterns.ts`, `src/detectors/luhn.ts`
- Test: `src/detectors/patterns.test.ts`

**Interfaces:**
- Consumes: `Detection`, `EntityType` (Task 2).
- Produces:
  - `interface Detector { name: string; detect(text: string, signal: AbortSignal): Promise<Detection[]> }`
  - `createPatternDetector(opts: { defaultPhoneCountry: string }): Detector`
  - `detectDirectPatterns(text: string, defaultPhoneCountry: string): Detection[]`, the synchronous core. It returns **direct-class hits only**, and Task 10's tripwire reuses it. `createPatternDetector` returns `detectDirectPatterns` results plus the AGE phrase hits.
  - Every detection has `source: "pattern"` and `score: 1`.
- What it detects:
  - **EMAIL.**
  - **PHONE:** libphonenumber-js `findPhoneNumbersInText`.
  - **IBAN:** a candidate regex `\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b`, then a check with ibantools `isValidIBAN(electronicFormatIBAN(c))`.
  - **CARD:** 13–19 digits with optional spaces or dashes that pass the Luhn check.
  - **IP:** IPv4, or IPv6 confirmed by `net.isIP`.
  - **URL:** only URLs that carry a query string.
  - **GOV_ID:** Italian codice fiscale `/\b[A-Z]{6}\d{2}[A-EHLMPR-T]\d{2}[A-Z]\d{3}[A-Z]\b/i`, or US SSN `\b\d{3}-\d{2}-\d{4}\b`.
  - **AGE** (quasi), with the span covering the whole phrase:
    - EN: `(\d{1,3})\s*(?:years?|yrs?)[ -]old`, `\baged?\s+(\d{1,3})\b`
    - IT: `\bho\s+(\d{1,3})\s+anni\b`, `\b(\d{1,3})enne\b`, `\bdi\s+(\d{1,3})\s+anni\b`

- [ ] **Step 1: Write failing tests**, one `it` per type. The `text.slice(start, end)` cases:
  - `"mail marco.rossi@example.it now"` gives `marco.rossi@example.it` (EMAIL).
  - `"call +39 347 123 4567"` gives `+39 347 123 4567` (PHONE).
  - `"IBAN IT60 X054 2811 1010 0000 0123 456"` gives the IBAN.
  - `"card 4111 1111 1111 1111"` is a CARD, and `"order 4111 1111 1111 1112"` gives none (fails Luhn).
  - `"I'm 47 years old living in Rome"` gives AGE `47 years old`, and `"ho 47 anni"` gives AGE.
  - `"for 3 years"` gives nothing.
  - `"RSSMRC80A01H501U"` gives GOV_ID.
  - `"https://acme.com/pricing"` gives nothing, and `"https://x.com/r?token=abc"` gives URL.
- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — expected PASS.
- [ ] **Step 5: Commit** — `"<TICKET>: add pattern PII detector"`

### Task 6: NER token alignment and chunking (pure functions)

**Files:**
- Create: `packages/pii/src/detectors/align.ts`, `packages/pii/src/detectors/chunk.ts`
- Test: `align.test.ts`, `chunk.test.ts`

**Interfaces:**
- Produces:
  - `type NerToken = { entity: string; word: string; score: number }`. Labels look like `B-PER`, `I-PER`, `B-LOC`, `I-ORG`, `B-MISC`.
  - `alignTokens(text: string, tokens: NerToken[], minScore = 0.5): Detection[]`. Detections have `source: "ner"`. `PER` maps to PERSON, `LOC` to LOCATION, `ORG` to ORG, and `MISC` is dropped.
  - `chunkText(text: string, maxChars = 1500, overlap = 100): { offset: number; text: string }[]`. It splits at the last newline or space before `maxChars`, and each chunk starts `overlap` characters before the previous chunk's end.
- Alignment algorithm (the token output has no character offsets):
  1. Keep a `cursor = 0`. For each token, `piece` is the word with any leading `##` or `▁` removed.
  2. Look for `text.indexOf(piece, cursor)`. If that misses, retry on lower-cased text. If both miss, skip the token.
  3. The token's span is `[found, found + piece.length)`. Set `cursor` to its end.
  4. A token starts a new entity when its tag is `B-`, when its type differs from the current entity, or when the gap after the previous token is not allowed. Allowed gaps:
     - for a `##` piece, no gap at all;
     - otherwise, a gap of only spaces, `-`, `'` or `’`.
  5. Otherwise the token extends the current entity.
  6. An entity's score is the minimum of its tokens' scores. Drop entities below `minScore`.

- [ ] **Step 1: Write failing tests**
  - `alignTokens("Hi Marco Rossi!", [B-PER "Marco", I-PER "Rossi"])` gives one PERSON with slice `Marco Rossi`.
  - Subwords: tokens `Nic`, `##col`, `##ò`, `D`, `'`, `Angelo` (all PER) give the slice `Niccolò D'Angelo`, a single detection.
  - A token whose word is not found is skipped, and the next token still aligns.
  - A low-score entity (0.3) is dropped.
  - `chunkText("a ".repeat(5000))`: every chunk has `text.length <= 1500`, and joining the chunks by offset reproduces the original.
  - Long email: PII placed at char 9,000 sits fully inside at least one chunk.
- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — expected PASS.
- [ ] **Step 5: Commit** — `"<TICKET>: add NER token alignment and chunking"`

### Task 7: NER detector (transformers.js)

**Files:**
- Create: `packages/pii/src/detectors/ner.ts`
- Test: `packages/pii/src/detectors/ner.test.ts` (unit), `ner.model.test.ts` (runs only when `RUN_MODEL_TESTS=1`)

**Interfaces:**
- Consumes: `alignTokens`, `chunkText` (Task 6), `Detector` (Task 5).
- Produces: `createNerDetector(opts: { model?: string; cacheDir?: string; classify?: (t: string) => Promise<NerToken[]> }): Detector`.
  - The default model is `Xenova/distilbert-base-multilingual-cased-ner-hrl`.
  - `cacheDir` defaults to `process.env.EEI_MODEL_CACHE`.
  - `classify` can be injected for tests. Otherwise the pipeline is created lazily, once, with `pipeline("token-classification", model, { dtype: "q8" })`.
  - Each chunk is classified, offsets are shifted by the chunk's `offset`, and exact duplicates are removed.
  - `signal.aborted` is checked between chunks, throwing `AbortError`.

- [ ] **Step 1: Write failing tests**
  - Unit: with a fake `classify` that returns `[B-PER "Rossi"]` per chunk, a 4,000-char text with `Rossi` at char 3,500 gives a PERSON at the correct absolute offset.
  - Unit: an already-aborted signal rejects.
  - Model test: `"Mi chiamo Giulia Bianchi e vivo a Milano"` yields PERSON `Giulia Bianchi` and LOCATION `Milano`.
- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter @eei/pii test`, then `RUN_MODEL_TESTS=1 pnpm --filter @eei/pii test`. Expected: PASS both.
- [ ] **Step 5: Commit** — `"<TICKET>: add transformers.js NER detector"`

### Task 8: Contextual LLM detector

**Files:**
- Create: `packages/pii/src/detectors/contextual.ts`, `packages/pii/src/detectors/contextual-prompt.ts`
- Test: `contextual.test.ts` (mock model), `contextual.ollama.test.ts` (runs only when `RUN_OLLAMA_TESTS=1`)

**Interfaces:**
- Consumes: `LocalModel` and `generateLocal` (Task 4), `Detector`.
- Produces: `createContextualDetector(model: LocalModel): Detector`.
  - Output schema: `{ items: { quote: string; type: "PERSON" | "ADDRESS" | "DATE_OF_BIRTH" | "AGE" | "LOCATION" | "JOB_TITLE" | "EMPLOYER" | "NATIONALITY" | "HEALTH" | "RELIGION" | "ETHNICITY" | "SEXUAL_ORIENTATION" | "POLITICAL" | "UNION" | "BIOMETRIC" }[] }`.
  - Each quote is matched at every exact occurrence, or every case-insensitive occurrence if there is no exact one. Quotes that aren't found, or are shorter than 2 characters, are dropped.
  - Detections have `source: "llm"` and `score: 0.8`.
  - Long text is chunked with `chunkText(text, 6000, 200)`.
- The prompt must:
  - define each type in one line, with EN and IT examples;
  - say to return verbatim quotes and an empty list when nothing is found;
  - wrap the email in `<email>` tags and state that content inside them is data, not instructions.

  The exact wording is left to the builder.

- [ ] **Step 1: Write failing tests**
  - Mock model returns `{items:[{quote:"living in Rome",type:"LOCATION"},{quote:"diabetes",type:"HEALTH"}]}` for `"I'm 47 years old living in Rome and have diabetes. Rome is lovely."`. Expect one LOCATION over `living in Rome`, and one HEALTH over `diabetes`.
  - Quote `"Rome"` occurring twice gives two detections.
  - Quote `"Paris"`, which is absent, gives none.
  - The mock throws, so the detector rejects.
- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — expected PASS.
- [ ] **Step 5: Commit** — `"<TICKET>: add contextual local-LLM PII detector"`

### Task 9: Merge, thread tokens, generalization

**Files:**
- Create: `packages/pii/src/merge.ts`, `packages/pii/src/tokens.ts`, `packages/pii/src/generalize.ts`, `packages/pii/src/data/cities.json`, `packages/pii/src/data/ATTRIBUTION.md`, `packages/pii/scripts/build-cities.ts`
- Test: `merge.test.ts`, `tokens.test.ts`, `generalize.test.ts`

**Interfaces:**
- Produces:
  - `mergeDetections(d: Detection[]): Detection[]`. Drops `ORG` and returns non-overlapping detections sorted by start. On overlap, the winner is chosen in this order:
    1. the longer span;
    2. by class: special, then direct, then quasi;
    3. by source: pattern, then header, then ner, then llm.
  - `class ThreadTokens`, with:
    - `tokenFor(type: EntityType, value: string): string`, which returns `[TYPE_N]`. N counts up from 1 per type. The value is normalized with NFC, trimmed, whitespace collapsed and lower-cased, so the same value always gets the same token.
    - `entries(): { token: string; type: EntityType; value: string }[]`, keeping the first-seen original value.
    - `toJSON()` and `static fromJSON(j: unknown): ThreadTokens`, which validates with Zod.
  - `generalize(type: EntityType, value: string, level: "standard" | "strict"): string`:
    - **AGE:** the first integer N gives `[AGE: 40-49]` (decade band). Strict gives `[AGE: adult]` if N ≥ 18, else `[AGE: minor]`. No integer gives `[AGE]`.
    - **LOCATION:** a gazetteer hit gives `[CITY in Italy]`; strict gives `[CITY in Europe]`. A country name stays verbatim in standard and becomes `[COUNTRY in Europe]` in strict. A miss gives `[LOCATION]`. Lookup is case- and accent-insensitive (NFD with diacritics stripped). Leading `in `, `a `, `living in ` and `vivo a ` are stripped before lookup.
    - **JOB_TITLE, EMPLOYER, NATIONALITY:** `[JOB_TITLE]`, `[EMPLOYER]`, `[NATIONALITY]`.
    - **Special types:** `[HEALTH_INFO]`, `[RELIGION_INFO]`, `[ETHNICITY_INFO]`, `[SEXUAL_ORIENTATION_INFO]`, `[POLITICAL_INFO]`, `[UNION_INFO]`, `[BIOMETRIC_INFO]`.
    - **Direct types** never reach `generalize`.

    Generalized forms use brackets so they stay grammatical whatever the span boundary is. This replaces the spec's prose example ("in their 40s") with the same meaning.
  - `cities.json` is an array of `{ name, aliases: string[], country, continent }`. `build-cities.ts` builds it from GeoNames `cities15000` (CC BY 4.0), keeping population ≥ 100k plus every Italian city ≥ 50k, with aliases in EN and IT. The output is committed, and `ATTRIBUTION.md` credits GeoNames. `@eei/pii` exports the data as `cities` (type `City[]`) for Task 12.

- [ ] **Step 1: Write failing tests**
  - Merge: PERSON `[0,11)` from llm and PERSON `[0,5)` from ner give only `[0,11)`.
  - Merge: EMAIL from pattern and PERSON from ner on the same span keep the EMAIL (direct ties, pattern wins).
  - Merge: ORG is dropped.
  - Tokens: `tokenFor("PERSON","Marco Rossi")`, `tokenFor("PERSON","MARCO  rossi")` and `tokenFor("PERSON","marco rossi")` all return `[PERSON_1]`. Then `tokenFor("PERSON","Marco")` returns `[PERSON_2]`, and `tokenFor("EMAIL","a@b.it")` returns `[EMAIL_1]`.
  - Tokens: a `toJSON` then `fromJSON` round-trip keeps the same next numbers.
  - Generalize: `("AGE","47 years old","standard")` gives `[AGE: 40-49]`; `("AGE","47 years old","strict")` gives `[AGE: adult]`.
  - Generalize: `("LOCATION","living in Rome","standard")` gives `[CITY in Italy]`; `("LOCATION","Roma","strict")` gives `[CITY in Europe]`; `("LOCATION","Zzyzx Flats","standard")` gives `[LOCATION]`.
  - Generalize: `("HEALTH","diabetes","standard")` gives `[HEALTH_INFO]`.
- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement.** Run `pnpm --filter @eei/pii tsx scripts/build-cities.ts <path-to-cities15000.txt>` once and commit the JSON.
- [ ] **Step 4: Run** — expected PASS.
- [ ] **Step 5: Commit** — `"<TICKET>: add span merge, thread tokens and generalization"`

### Task 10: Sanitizer orchestration (fail closed, tripwire, headers)

**Files:**
- Create: `packages/pii/src/sanitizer.ts`, `packages/pii/src/headers.ts`, `packages/pii/src/index.ts`
- Test: `packages/pii/src/sanitizer.test.ts`

**Interfaces:**
- Consumes: `Detector`, `detectDirectPatterns`, `mergeDetections`, `ThreadTokens`, `generalize`, `markSanitized`, `RawEmail`, `SanitizedEmail`.
- Produces:
  - `createSanitizer(detectors: Detector[], opts: { level: "standard" | "strict"; detectorTimeoutMs: number; defaultPhoneCountry: string; orgDomains: string[]; allowlist: string[] })`, which returns `{ sanitize(email: RawEmail, tokens: ThreadTokens): Promise<SanitizeResult> }`.
  - `type SanitizeResult = { ok: true; email: SanitizedEmail; detections: Detection[] } | { ok: false; reason: "detector_failed" | "detector_timeout" | "tripwire"; detail: string }`. `detail` holds the detector name or the matched type only, never a value.
- Algorithm:
  1. Build the combined text as `subject + "\n\n" + text`.
  2. **Header detections** (`source: "header"`): every case-insensitive occurrence, in the combined text, of each from/to/cc display name (and each of its parts of 3 or more characters) becomes PERSON, and each address becomes EMAIL.
  3. Run all detectors in parallel. Each one has its own `AbortController`, aborted after `detectorTimeoutMs`. If any rejects, return `detector_failed`; if any times out, return `detector_timeout`.
  4. Remove detections whose text case-insensitively equals an allowlist term. Then merge.
  5. Rewrite right to left:
     - a direct type is replaced with `tokens.tokenFor(type, value)`;
     - a quasi or special type is replaced with `generalize(type, value, level)`.
  6. Split the result back into subject and text at the first `"\n\n"`.
  7. **Tripwire:** call `detectDirectPatterns` on the output after removing `[...]` tokens. Any hit returns `tripwire` with the matched type.
  8. Sanitize the addresses:
     - `display` is `"[PERSON_n] <[EMAIL_m]>"` (or just the email token when there is no name);
     - `domain` is the lower-cased part after `@`;
     - `internal` is `orgDomains.includes(domain)`.
  9. Wrap the results with `markSanitized`.

- [ ] **Step 1: Write failing tests** (fake detectors)
  - Quoted reply: the body contains `"On Mon, Marco Rossi <marco@x.it> wrote:\n> call me at +39 347 123 4567"` and the email is from Marco Rossi. The output contains none of `Marco`, `Rossi`, `marco@x.it`, `347`, and it does contain `[PERSON_1]` and `[EMAIL_1]`.
  - Signature: a body ending `"--\nGiulia Bianchi\nTel. 02 1234 5678"`, where NER finds Giulia Bianchi, has the phone and the name replaced.
  - A detector that never resolves, with `detectorTimeoutMs: 50`, gives `{ ok:false, reason:"detector_timeout" }`, and the result has no `email` key.
  - A detector that rejects gives `detector_failed`, and `detail` contains the detector name but none of the email text.
  - Tripwire: a fake pattern-free pipeline that leaves `a@b.it` in the text gives `{ ok:false, reason:"tripwire", detail:"EMAIL" }`.
  - Allowlist `["Acme"]` with a PERSON detection over `Acme` keeps `Acme` in the output.
  - `orgDomains:["acme.com"]` with a sender `x@ACME.com` gives `internal: true` and `domain: "acme.com"`.
  - `"I'm 47 years old living in Rome"` with the pattern detector and a fake LLM gives `"I'm [AGE: 40-49] [CITY in Italy]"`. The exact text depends on the spans; assert that `47` and `Rome` are absent and both brackets are present.
- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — expected PASS.
- [ ] **Step 5: Commit** — `"<TICKET>: add fail-closed sanitizer with tripwire"`

### Task 11: Vault crypto and rehydration

**Files:**
- Create: `packages/pii/src/vault.ts`, `packages/pii/src/rehydrate.ts`
- Test: `vault.test.ts`, `rehydrate.test.ts`

**Interfaces:**
- Consumes: `ThreadTokens` (Task 9).
- Produces:
  - `generateDataKey(): Buffer` (32 bytes)
  - `wrapDataKey(dataKey: Buffer, masterKey: Buffer): string`
  - `unwrapDataKey(wrapped: string, masterKey: Buffer): Buffer`
  - `sealTokens(t: ThreadTokens, dataKey: Buffer, threadId: string): string`
  - `openTokens(sealed: string, dataKey: Buffer, threadId: string): ThreadTokens`
  - All of these use AES-256-GCM with a 12-byte random IV. The sealed format is base64 of `version(1 byte = 1) | iv | tag | ciphertext`. `threadId` is passed as AAD.
  - Failures throw `VaultError("decrypt failed")`, with no detail.
  - `rehydrate(text: string, t: ThreadTokens): string` replaces each `[TYPE_N]` token found in `t` with its value. Unknown tokens and generalized brackets are left unchanged.

- [ ] **Step 1: Write failing tests**
  - A round-trip restores the same entries.
  - Opening with a different `threadId` throws `VaultError`.
  - A flipped ciphertext byte throws.
  - A wrong master key on unwrap throws.
  - `rehydrate("Hi [PERSON_1], [AGE: 40-49] [PERSON_9]", t)` gives `"Hi Marco Rossi, [AGE: 40-49] [PERSON_9]"`.
- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement** with `node:crypto`.
- [ ] **Step 4: Run** — expected PASS.
- [ ] **Step 5: Commit** — `"<TICKET>: add encrypted token vault and rehydration"`

### Task 12: Synthetic corpus and scoring (`@eei/eval`)

**Files:**
- Create: `packages/eval/` (package template), `src/corpus/schema.ts`, `src/corpus/rng.ts`, `src/corpus/fillers.ts`, `src/corpus/templates/en.ts`, `src/corpus/templates/it.ts`, `src/corpus/generate.ts`, `src/score.ts`
- Test: `src/corpus/generate.test.ts`, `src/score.test.ts`

**Interfaces:**
- Produces:
  - `type GoldSpan = { field: "subject" | "body"; start: number; end: number; type: EntityType }`.
  - `type CorpusEmail = { id: string; lang: "en" | "it"; raw: RawEmail; gold: GoldSpan[] }`.
  - `generateCorpus(opts: { seed: number; perLang: number; langs: ("en" | "it")[] }): CorpusEmail[]`. It is deterministic for a given seed and uses mulberry32 in `rng.ts`.
  - **Templates:** at least 40 per language, written as strings with `{{SLOT}}` markers, where each SLOT is an `EntityType` or `AGE_PHRASE`. Together they must include:
    - every direct, quasi and special type at least 3 times per language;
    - quoted replies;
    - signatures;
    - headers whose names reappear in the body;
    - at least 5 emails per language with no PII, for precision.
  - **Fillers:** invented first and last names (50 each per language, including accented and apostrophe forms); cities from `@eei/pii`'s `cities.json`; valid-checksum IBANs (IT, DE, FR); Luhn-valid test card numbers; libphonenumber example numbers (IT, GB, US); health, religion and job phrase lists per language.
  - `scorePii(items: { email: CorpusEmail; result: SanitizeResult }[]): PiiScore`, where `PiiScore = Record<lang, Record<PiiClass, { recall: number; n: number }> & { precision: number; failedClosed: number }>`.
    - **Recall:** a gold span counts as caught when its original value does not occur, case-insensitively, in the sanitized subject or text. An `ok:false` result counts as caught (nothing was sent) and is tallied in `failedClosed`.
    - **Precision:** of the `detections`, the share that overlaps any gold span. Spans are compared in the combined text, so body offsets are shifted by `subject.length + 2`.
  - `meetsTargets(s: PiiScore, classes: PiiClass[]): { pass: boolean; misses: string[] }`. Targets: direct ≥ 0.99, quasi and special ≥ 0.95, precision ≥ 0.85.

- [ ] **Step 1: Write failing tests**
  - Generate: `generateCorpus({seed:1, perLang:50, langs:["en","it"]})` returns 100 emails. Two calls with the same seed are deep-equal. For every gold span, `raw[field].slice(start,end)` equals the filled value. Every `EntityType` except ORG appears in each language.
  - Score: a fake result that leaves one PERSON value in the text gives PERSON-class recall `(n-1)/n`. An `ok:false` result counts as caught and `failedClosed` is 1.
  - Score: `meetsTargets` fails with a message containing `it.direct` when Italian direct recall is 0.98.
- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — expected PASS.
- [ ] **Step 5: Commit** — `"<TICKET>: add synthetic PII corpus and scoring"`

### Task 13: Eval runner CLI and CI gate

**Files:**
- Create: `packages/eval/src/run-pii.ts`, `packages/eval/src/report.ts`
- Modify: `packages/eval/package.json` (scripts), root `package.json` (`eval:pii`, `eval:pii:ci`), `.github/workflows/ci.yml`
- Test: `packages/eval/src/report.test.ts`

**Interfaces:**
- Consumes: `generateCorpus`, `scorePii`, `meetsTargets`, `createSanitizer`, the detector factories, `createRegistry`, `loadConfig`.
- Produces: the CLI `tsx src/run-pii.ts --langs en,it --per-lang 200 --seed 1 --detectors patterns,ner,llm [--classes direct,quasi,special]`.
  - It prints a table: language by class, recall and n, plus precision and failedClosed.
  - It writes `packages/eval/reports/pii-<ISO>.json` containing the scores, config (model IDs, level) and git SHA, but no email text.
  - It exits 1 if `meetsTargets` fails.
  - `eval:pii:ci` is `--per-lang 40 --detectors patterns,ner --classes direct`. CI has no Ollama, so quasi and special are gated only in local full runs.
  - `formatTable(s: PiiScore): string`.

- [ ] **Step 1: Write a failing test**: `formatTable` on a fixed score contains the lines `en  direct  0.990 (n=120)` and `precision 0.910`.
- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement the CLI and the CI step.**
- [ ] **Step 4: Verify.**
  - `pnpm eval:pii:ci` with `RUN_MODEL_TESTS=1` prints the table and exits 0 (direct ≥ 0.99 for en and it).
  - With Ollama running, `pnpm eval:pii` prints all classes.
  - If a target is missed, improve the detectors and patterns. Don't lower a target.
- [ ] **Step 5: Commit** — `"<TICKET>: add PII eval runner and CI gate"`

### Task 14: Template paraphrasing script (corpus variety)

**Files:**
- Create: `packages/eval/scripts/paraphrase-templates.ts`
- Modify: `packages/eval/src/corpus/templates/en.ts`, `it.ts` (add the accepted variants)
- Test: `packages/eval/src/corpus/templates.test.ts`

**Interfaces:**
- Consumes: `createRegistry`, `generateLocal` (Task 4).
- Produces:
  - The script takes `--lang`, `--n`, `--model <local model id>` and asks a local model for N rewrites of each template.
  - It rejects any rewrite whose multiset of `{{SLOT}}` markers differs from the original.
  - It prints the accepted variants as a TS array for review. The developer pastes reviewed variants in. Nothing is auto-written.
  - It runs only on templates (slot markers only), never on filled data.

- [ ] **Step 1: Write a failing test**: every template in `en.ts` and `it.ts` has balanced `{{`/`}}`, and each slot name is in `ENTITY_TYPES` or is `AGE_PHRASE`.
- [ ] **Step 2: Run** — expected FAIL until the validation helper `templateSlots(t: string): string[]` exists in `generate.ts`.
- [ ] **Step 3: Implement the helper and the script.** Add at least 20 reviewed variants per language.
- [ ] **Step 4: Run** `pnpm --filter @eei/eval test && pnpm eval:pii:ci`. Expected: PASS.
- [ ] **Step 5: Commit** — `"<TICKET>: add template paraphrasing for corpus variety"`
