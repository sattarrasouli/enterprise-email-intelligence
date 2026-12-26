# Enterprise Email Intelligence

A TypeScript system that reads a company's incoming email, removes personal data
from it **locally**, and only then lets an LLM (cloud or local) understand it.
The aim is to use capable cloud models on business email without sending names,
phone numbers, IBANs or health details to them.

It is built as a Forward Deployed Engineer portfolio project and for real use on
a company mailbox. Phase 0 (foundation) and Phase 1 (the PII layer and its
evaluation) are built. Phase 2 (Gmail ingest) runs from Gmail to Postgres in the
automated tests, which use a stand-in for Gmail; it has **not been tried against
real Google or with a real Ollama model yet**. Analysis, drafts and the web app are later phases; see the
[Phase plan](#phase-plan).

## Architecture

Target design (from the [design spec](docs/superpowers/specs/2026-12-25-email-intelligence-design.md), section 5).
Steps 1 and 2 and the trust line exist so far.

```
 Gmail ──► 1 INGEST      fetch, parse MIME → RawEmail (memory only)
           2 SANITIZE    packages/pii, local only
               a patterns  b NER (transformers.js)  c local LLM (contextual)
               → merge → tokens / generalizations → tripwire → SanitizedEmail
               → real↔token map → encrypted vault
 ═══════════ TRUST LINE: only SanitizedText crosses ═══════════
           3 UNDERSTAND  packages/llm, any model by config → structured insight
           4 ACT         labels, drafts (rehydrated for the mailbox owner), digest
```

## Packages

| Package | What it holds |
|---|---|
| `@eei/core` | Email and PII types, Zod schemas, the `SanitizedText` brand, validated app config |
| `@eei/llm` | Model registry (`provider:model` ids), local/cloud locality, `generateLocal` / `generateSafe` |
| `@eei/pii` | Pattern, NER and contextual detectors, span merge, thread tokens, generalizer, sanitizer, vault, rehydration |
| `@eei/connectors` | Gmail client, Google sign-in, MIME parsing into an in-memory `RawEmail` |
| `@eei/db` | Postgres schema, migrations, row-level security per org, sealed tokens |
| `@eei/worker` (`apps/worker`) | The process that syncs, sanitizes and stores mail, and the mailbox commands |
| `@eei/eval` | Synthetic EN/IT corpus with gold spans, scoring, the PII eval runner and CI gate |

## How to run

Requires Node 24.2 or newer and pnpm 12 (`packageManager` pins pnpm@12.9.1).

```bash
pnpm install
pnpm build && pnpm typecheck && pnpm lint && pnpm test

# The same tests plus those that need Postgres and Redis, on throwaway servers
# (needs both installed; without them these tests are skipped)
pnpm test:local

# Real-model NER tests (downloads ~135 MB once into the cache dir)
RUN_MODEL_TESTS=1 EEI_MODEL_CACHE=$PWD/.cache/models pnpm --filter @eei/pii test

# The CI gate: seed 1, 40 emails per language, patterns + NER, direct identifiers
RUN_MODEL_TESTS=1 EEI_MODEL_CACHE=.cache/models pnpm eval:pii:ci

# Full eval with the local LLM stage (needs Ollama running and the model pulled)
ollama pull llama3.2:3b
LLM_SANITIZE=ollama:llama3.2:3b VAULT_MASTER_KEY=$(openssl rand -base64 32) \
  EEI_MODEL_CACHE=.cache/models pnpm eval:pii
```

`PII_DETECTOR_TIMEOUT_MS` (default 20000) sets the time each detector may take per
6,000-character chunk of a message, and the limit of the eval's startup probe (both eval tasks pass it through Turbo;
CI sets 120000 so a cold-cache model download fits in the probe). Reports are written to
`packages/eval/reports/` and hold scores and run metadata only, never email text.

### Gmail ingest

Needs Postgres, Redis, Ollama and a Google OAuth client. The
[Gmail runbook](docs/runbook-gmail.md) has the full setup. With `.env` filled in:

```bash
pnpm db:migrate        # create or update the tables
pnpm mailbox:connect   # sign in with Google in the browser
pnpm worker            # sync and ingest until Ctrl-C
pnpm mailbox:status    # message counts per mailbox, no addresses
pnpm mailbox:retry     # process the needs_review messages again
```

Mail is polled every 2 minutes. An optional Pub/Sub pull subscription makes syncs start sooner; see
[Faster syncs with Pub/Sub](docs/runbook-gmail.md#faster-syncs-with-pubsub).

Do not expose Postgres or Redis publicly.

## Privacy design

- **Layered detection.** (a) Regexes with validators: libphonenumber, IBAN
  checksums, Luhn, codice fiscale, SSN, prefixed and keyword-led account IDs,
  EN/IT street addresses, keyword-anchored birth dates, personal URLs, IPs.
  Email addresses are also found percent-encoded or as base64 or hex, as tracking
  links carry them; of links behind HTML text only the scheme and host are kept.
  (b) A multilingual NER model (`Xenova/distilbert-base-multilingual-cased-ner-hrl`)
  on CPU via transformers.js. Its output has no character offsets, so tokens are
  aligned back to the source text. Chunks are sized by the model's own tokenizer
  (at most 510 tokens), so nothing gets cut off by the model's 512-token limit.
  (c) A small local LLM, asked for quasi-identifiers and special categories.
  Overlapping spans are merged into one span over their union, typed by the
  winner (longest, then special > direct > quasi, then source).
- **Tokens and bracketed generalization.** Direct identifiers become stable
  per-thread tokens (`[PERSON_1]`, `[IBAN_2]`); senders and recipients are
  tokenized too, keeping only the domain and an internal/external flag.
  Quasi-identifiers are generalized in brackets: `[AGE: 40-49]`,
  `[CITY in Italy]` (`[CITY in Europe]` at the strict level). Special
  categories become a label (`[HEALTH_INFO]`). Brackets mark every replacement
  for the downstream LLM, so it can tell redactions from email content.
- **Type guarantees.** `SanitizedText` is a branded string that only the
  sanitizer can create (through `@eei/core/internal`). `generateSafe` accepts
  only `SanitizedText` as its prompt; `generateLocal` accepts raw text but only
  with a `LocalModel`, which only the registry's `resolveLocal` can create. The
  contextual detector takes a `LocalModel`, and `assertSanitizeIsLocal` (run at
  eval and worker startup) fails if `LLM_SANITIZE` is not local.
- **Fail closed.** Input is validated with Zod. If any detector throws, returns
  malformed spans or times out, `sanitize` returns `{ ok: false, reason }` and
  no text at all. Errors carry detector names, entity types and counts, never values.
- **Tripwire.** After rewriting, the pattern detector runs again on the kept
  original text (inserted replacements blanked). Any hit fails the email closed.
- **Vault.** The per-thread real↔token map is sealed with AES-256-GCM under a
  per-org data key, which is wrapped by a master key from env. Rehydration
  restores exact tokens only, for drafts into the owner's own mailbox.
- **Raw mail stays in memory.** The worker fetches a message, sanitizes it and
  stores the result in one job. Redis holds IDs only, logs hold IDs, counts and
  codes, and a message that cannot be sanitized is stored as `needs_review`
  without any text.

## Measured results

Run on 2026-12-25 at commit `e64f7c792ee78d11d322f41f49921f1aacb64994`, detectors
patterns + NER, direct identifiers only. Targets: direct recall ≥ 0.99, precision
≥ 0.85, no detector errors, tripwires ≤ 1% per language. Values are truncated to
three decimals.

**CI gate** (`pnpm eval:pii:ci`: seed 1, 40 emails per language). Exit 1. In CI
this is report-only for now: a missed gate shows as a warning, while a crash or a
failed startup probe (exit 2) still fails the build.

```
en  direct  1.000 (n=121)
en  precision 0.950  failedClosed 0
en  failures  detector_failed 0  detector_timeout 0  invalid_input 0  tripwire 0/40
it  direct  0.983 (n=122)
it  precision 0.948  failedClosed 0
it  failures  detector_failed 0  detector_timeout 0  invalid_input 0  tripwire 0/40
FAIL gate missed: it.direct 0.984 < 0.99
```

**Held-out** (seed 7, 200 emails per language, same detectors). Exit 1:

```
en  direct  0.982 (n=616)
en  precision 0.956  failedClosed 0
en  failures  detector_failed 0  detector_timeout 0  invalid_input 0  tripwire 0/200
it  direct  0.978 (n=619)
it  precision 0.961  failedClosed 0
it  failures  detector_failed 0  detector_timeout 0  invalid_input 0  tripwire 0/200
FAIL gate missed: en.direct 0.982 < 0.99; it.direct 0.979 < 0.99
```

(The `FAIL` line rounds and the table truncates, so 0.9836 shows as 0.983 in
the table and 0.984 on the `FAIL` line.)

On the held-out run, the misses are ACCOUNT (en 17/22, it 18/24 caught) and
PERSON (en 389/395, it 389/396). The ACCOUNT misses are bare digit runs with no
account keyword next to them, which the latest corpus added on purpose. PERSON
misses alone are enough to keep recall below 0.99, so the gate is currently red
in both runs; the detectors have not been tuned to this corpus yet.

## Limitations

- Gmail ingest has only run against a stand-in for Google, not a real mailbox, and
  the worker has not run with a real Ollama model yet. No speed or latency has
  been measured. A local model that is too slow for a message sends it to
  `needs_review`, from where `pnpm mailbox:retry` takes it back; see `PII_DETECTOR_TIMEOUT_MS` in the
  [runbook](docs/runbook-gmail.md#3-settings).
- The CI numbers use patterns + NER only. The detectors were tuned while
  looking at seed 1, so the seed 7 held-out run is the fairer estimate.
- Without the local LLM stage, PERSON recall is about 0.98 per language (held-out
  run above). That is below the 0.99 direct target on its own.
- Quasi-identifier and special-category recall have **not** been measured yet:
  the local LLM stage needs Ollama, which was not available here.
- `DATE_OF_BIRTH` is tokenized as a direct identifier. That is stricter than the
  spec's month/year generalization, and it is a deliberate deviation.
- Partial leaks of quasi, special, EMAIL, ADDRESS, URL, IP and DATE_OF_BIRTH
  values are scored by whole-value matching, so a partly surviving value can count as caught. PERSON
  (any name part) and digit-bearing types (any 6-digit run) are scored stricter.
- Addresses written to be unreadable for machines (`mario at example dot com`), hashed
  or encrypted ones, and links that the sender broke across lines are not recognized
  as addresses.
- The corpus is synthetic (templates plus paraphrases, invented names, fictional
  domains). Real mail will be messier. Phone numbers are random numbers that
  pass libphonenumber validation, not reserved fiction ranges.
- `labels` and `messageId` pass through the sanitizer unchanged. They must
  never be sent to a cloud model.
- `generateSafe` brands only the prompt. Its `system` prompt is plain text and
  must stay constant text, never built from email content.

## Phase plan

Phases 0 to 7 (foundation, PII, Gmail ingest, understand, act, product, deploy,
client pilot) and their done-when criteria are in section 7 of the
[design spec](docs/superpowers/specs/2026-12-25-email-intelligence-design.md#7-build-phases).
The implementation plan for this branch is in `docs/superpowers/plans/`.
