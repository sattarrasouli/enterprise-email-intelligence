# Enterprise Email Intelligence

A TypeScript system that reads a company's incoming email, removes personal data
from it **locally**, and only then lets an LLM (cloud or local) understand it.
The aim is to use capable cloud models on business email without sending names,
phone numbers, IBANs or health details to them.

It is built as a Forward Deployed Engineer portfolio project and for real use on
a company mailbox. What it does:

- reads new Gmail mail, hides personal data on your own machine, and stores only the result;
- sorts and summarizes each message with any model you choose, cloud or local;
- labels mail in Gmail, drafts replies and puts a morning digest into the inbox. It never sends anything;
- shows it all in a dashboard where people see only their own mail, and every look at a hidden value is recorded.

**Status:** all parts are built and pass their automated tests, which use stand-ins
for Google and for the models. It has **not been run against real Google, a real
Ollama model or a real cloud model yet**, and there has been no company pilot.
The [case study](docs/case-study.md) tells the story of the design.

## Architecture

Target design (from the [design spec](docs/superpowers/specs/2026-12-25-email-intelligence-design.md), section 5).

```
 Gmail ──► 1 INGEST      fetch, parse MIME → RawEmail (memory only)
           2 SANITIZE    packages/pii, local only
               a patterns  b NER (transformers.js)  c local LLM (contextual)
               → merge → tokens / generalizations → tripwire → SanitizedEmail
               → real↔token map → encrypted vault
 ═══════════ TRUST LINE: only SanitizedText crosses ═══════════
           3 UNDERSTAND  packages/llm, any model by config → structured insight
           4 ACT         labels, drafts (rehydrated for the mailbox owner), digest
                                    │
                        Postgres (row security per org and mailbox)
                                    │
                 apps/api (sign-in, sharing, reveal, audit) ◄── apps/web
```

## Packages

| Package | What it holds |
|---|---|
| `@eei/core` | Email and PII types, Zod schemas, the `SanitizedText` brand, validated app config |
| `@eei/llm` | Model registry (`provider:model` ids), local/cloud locality, `generateLocal` / `generateSafe` |
| `@eei/pii` | Pattern, NER and contextual detectors, span merge, thread tokens, generalizer, sanitizer, vault, rehydration |
| `@eei/connectors` | Gmail client, Google sign-in, MIME parsing into an in-memory `RawEmail` |
| `@eei/db` | Postgres schema, migrations, row-level security per org, sealed tokens |
| `@eei/worker` (`apps/worker`) | Syncs, sanitizes, analyzes, labels, drafts, writes digests and deletes expired values; also the commands |
| `@eei/api` (`apps/api`) | Fastify API: Google sign-in, sharing, reveal, settings, audit log, export and deletion |
| `@eei/web` (`apps/web`) | Next.js dashboard |
| `@eei/eval` | Synthetic EN/IT corpus with gold spans, scoring, the PII eval and CI gate, and the model comparison |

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

### On a server

`infra/` holds the containers for one company on one server. Follow the
[deployment runbook](docs/runbook-deploy.md).

### Compare models

Runs 16 situations in English and Italian on each model and prints a table with
accuracy, cost and time:

```bash
pnpm eval:insight --models deepseek:deepseek-flash,ollama:llama3.2:3b
```

### On your own machine

Needs Postgres, Redis, Ollama and a Google OAuth client. The
[Gmail runbook](docs/runbook-gmail.md) has the full setup. With `.env` filled in:

```bash
pnpm db:migrate        # create or update the tables
pnpm mailbox:connect   # sign in with Google in the browser
pnpm worker            # sync and ingest until Ctrl-C
pnpm mailbox:status    # message counts per mailbox, no addresses
pnpm mailbox:retry     # process the needs_review messages again

pnpm user:add you@company.com   # the first person for the dashboard
pnpm api                        # in one terminal
pnpm web                        # in another, then open http://localhost:3000
```

Admins can add categories of their own under **Settings**, and choose there among the
models listed in `LLM_CHOICES`.

`LLM_ANALYZE` turns on sorting and summaries, `LLM_DRAFT` replies, and
`GMAIL_ACTIONS=on` everything that changes something in Gmail. Set the last one before
connecting the mailbox, because Google has to be asked for more than reading.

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
- **Models cannot act.** They have no tools. Their answers must match a schema, and
  anything in them that looks like a phone number or address is removed. Mail is
  marked as data, so instructions inside it are not followed; if one were, it could
  only spoil that message's summary or a draft that a person reads first. Bank,
  card and ID numbers stay hidden in drafts.
- **People see their own mail.** Postgres itself limits every query of the dashboard
  to the mailboxes a person owns or was given, whatever their role. Admins get
  numbers. A reveal is written to the audit log, which the app cannot change.
- **Mail that cannot be sanitized** is never shown to a cloud model and its text is not
  stored. If the model that reads mail runs locally, it may still choose a category,
  a priority and whether a reply is needed. That is all it can return, so nothing of
  the mail gets out. Otherwise the message is only marked for its owner to read in Gmail.
- **Real values expire.** They are deleted 30 days after a conversation's last message.
- **Raw mail stays in memory.** The worker fetches a message, sanitizes it and
  stores the result in one job. Redis holds IDs only, logs hold IDs, counts and
  codes, and a message that cannot be sanitized is stored as `needs_review`
  without any text.

## Measured results

Run on 2026-12-28 at commit `fae347f1633c17b2beb7bc49bfc47d10e5eef500`, detectors
patterns + NER, direct identifiers only. Targets: direct recall ≥ 0.99, precision
≥ 0.85, no detector errors, tripwires ≤ 1% per language. Values are truncated to
three decimals. No run had a detector error, a failed-closed email or a tripwire.

| Run | Emails per language | en recall | en precision | it recall | it precision | Gate |
|---|---|---|---|---|---|---|
| CI gate (`pnpm eval:pii:ci`, seed 1) | 40 | 1.000 (n=121) | 0.950 | 1.000 (n=122) | 0.922 | pass |
| Held-out, seed 7 | 200 | 0.993 (n=616) | 0.949 | 0.993 (n=619) | 0.928 | pass |
| Held-out, seed 11 | 200 | 0.993 (n=617) | 0.944 | 0.998 (n=619) | 0.939 | pass |

Before the fixes, seed 7 scored 0.982 (en) and 0.978 (it). The fixes were developed on
seeds 2 to 4. All seeds draw on the same templates and name lists, so the held-out
runs show new combinations, not new kinds of mail.

What is still missed on seed 7: account numbers without an account keyword (order
references, "record 086886", "file number 54268256"), which stay out on purpose because
order and invoice numbers are useful downstream, and 4 of 791 names.

In CI the gate is report-only for now: a missed gate shows as a warning, while a crash
or a failed startup probe (exit 2) still fails the build.

## Limitations

- Nothing has run against real Google, a real Ollama model or a real cloud model yet.
  No speed has been measured, and there are no numbers for sorting quality. A local
  model that is too slow for a message sends it to `needs_review`, from where
  `pnpm mailbox:retry` takes it back.
- One person belongs to one organization.
- If the worker dies in the moment between putting a digest into Gmail and noting it,
  the digest arrives twice.
- Traces go to an OpenTelemetry server you already have; none is part of `infra/`. They hold no
  prompts or answers, not even sanitized ones.
- The numbers use patterns + NER only. The detectors were tuned while looking at
  seeds 1 to 4, so the held-out runs are the fairer estimate.
- Some companies with name-like names are masked as people: 11 of 48 company mentions
  in a 200-email sample, against 3 before. The token can be turned back with the vault.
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

## What is next

A run on a real mailbox, measured with the dashboard's **Quality check** page, then a
company pilot. The [design spec](docs/superpowers/specs/2026-12-25-email-intelligence-design.md#7-build-phases)
lists when each phase counts as done. Later: Outlook, webhooks, attachments.
