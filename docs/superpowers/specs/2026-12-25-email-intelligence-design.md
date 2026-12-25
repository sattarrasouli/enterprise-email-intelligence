# Enterprise Email Intelligence — Design

Date: 2026-12-25 · Status: approved

## 1. Intent and why

A TypeScript product that reads a company's incoming email, strips personal
data out of it locally, lets an LLM understand it, and then helps people act
on it (labels, drafted replies, a morning digest).

It exists for two reasons at once:

1. **Portfolio for a Forward Deployed Engineer (FDE) role.** It must show the
   things FDEs are hired for: shipping into a real client's environment, messy
   real data, privacy and security constraints, measurable results, and a
   clear write-up.
2. **Real use.** It will be deployed for a real company and used on the
   author's own Gmail. It is a product, not a demo.

## 2. Goals, non-goals, anti-goals

**Goals**

- Process Gmail mail end to end: ingest → sanitize → understand → act.
- Sanitize PII *before* any text reaches a cloud LLM, including contextual
  identifiers in free text ("I'm 47 years old living in Rome…"), not only
  pattern-shaped data like emails and phone numbers.
- Work with **any LLM**: DeepSeek by default, plus local models (Ollama),
  any OpenAI-compatible server, and major cloud providers — chosen by config.
- Multi-company ready (org isolation) but deployable as one stack per client.
- Measured quality: published PII-detection and classification numbers,
  compared across models.

**Non-goals (v1)**

- Outlook / Microsoft 365 (designed for, built in a later phase).
- Attachment content (only filename and type are recorded, both sanitized).
- Auto-sending email. Ever, in v1.
- A mobile app.

**Anti-goals — failure even if it "works"**

- Raw PII reaching a cloud LLM, a log, a trace, or an error report.
- The LLM taking actions on its own (sending, deleting, forwarding).
- Over-redaction so heavy that summaries and drafts become useless.
- A demo that only runs on the author's laptop.

## 3. Constraints

- **TypeScript everywhere.** Non-TS pieces (Postgres, Redis, Ollama) are used
  only through TS clients.
- **PII detection runs locally.** The detector model may never be a cloud
  model; startup fails if configured otherwise.
- **DeepSeek's API is hosted in China.** Some clients (especially EU ones) will
  refuse it. Sanitization reduces the risk, and the swappable LLM layer lets
  those clients run open-weight models on their own hardware instead.
- **Gmail scopes are sensitive/restricted.** Use an *internal* Google Workspace
  app for a company deployment and a personal test app for the author's
  Gmail; a public multi-customer app would need Google's verification and
  security assessment (out of scope for v1).
- **Must run behind a firewall.** No public inbound endpoint required.
- Files under 500 lines; validate input at every boundary; no secrets in code.

## 4. Approaches considered

**LLM layer**

| Option | Trade-off |
|---|---|
| **A. Own `LlmProvider` interface on top of the Vercel AI SDK (`ai`)** — chosen | One call shape and Zod-validated structured output across DeepSeek (`@ai-sdk/deepseek`), Ollama (`ollama-ai-provider-v2`), any OpenAI-compatible server (`@ai-sdk/openai-compatible`) and the major clouds. Our wrapper adds the privacy type and locality rules. Small dependency on a fast-moving SDK. |
| B. `openai` npm package pointed at OpenAI-compatible endpoints | Fewest dependencies; DeepSeek and Ollama both speak this format. But non-compatible providers need separate code, and structured output differs per provider. |
| C. LangChain.js | Most integrations, but heavy abstraction for what is a few typed calls; harder to read in a portfolio. |

Picked A: "any LLM" with one typed code path; the wrapper stays thin.

**PII detection**

| Option | Trade-off |
|---|---|
| Patterns only | Fast, explainable; misses names and every contextual identifier. Fails the stated requirement. |
| Cloud PII service | Good accuracy, but sends raw PII to a third party — defeats the point. |
| **Layered local: patterns → local NER model → local LLM** — chosen | Catches direct, named and contextual identifiers without data leaving the machine. Slower and needs a local model runtime. |

**Deployment shape:** one Docker Compose stack per client (their server or
VPC) with an org-aware schema, rather than one shared SaaS. Matches how FDEs
deploy and keeps client data on client infrastructure.

## 5. Architecture

```
  Gmail (Workspace / personal)          Outlook (later)
        │ Pub/Sub pull subscription  +  periodic history sync (fallback)
        ▼
 ┌─ apps/worker ─────────────── one BullMQ job chain per email ─────────┐
 │ 1 INGEST      packages/connectors  fetch → parse MIME → RawEmail     │
 │ 2 SANITIZE    packages/pii (local only)                              │
 │     a patterns  b NER (transformers.js)  c local LLM (contextual)    │
 │     → tokens / generalizations → SanitizedEmail                      │
 │     → real↔token map → encrypted vault                               │
 │ ═══════ TRUST LINE: only SanitizedText crosses ═══════               │
 │ 3 UNDERSTAND  packages/llm  any model by config → EmailInsight (Zod) │
 │ 4 ACT         Gmail label + draft (rehydrated for owner) · digest    │
 └───────────────────────────────┬──────────────────────────────────────┘
                                 ▼
        Postgres (Drizzle, pgvector, row-level security) · Redis · audit log
                                 ▲
        apps/web (Next.js) ◄── apps/api (Fastify, sign-in, orgs)
```

### Repo layout

```
apps/
  api/          Fastify REST API, sign-in, org/user management, OAuth connect
  worker/       BullMQ pipeline stages and schedulers (digest, sync, retention)
  web/          Next.js + shadcn/ui dashboard
packages/
  core/         domain types, Zod schemas, SanitizedText brand, config schema
  connectors/   gmail (googleapis, @google-cloud/pubsub, mailparser); outlook later
  pii/          detectors, generalizer, tokenizer, vault, rehydrator
  llm/          model registry, LlmProvider, prompts, task functions
  db/           Drizzle schema, migrations, RLS policies
  eval/         synthetic corpus generator, PII + insight scoring, model comparison
infra/          docker-compose.yml, Dockerfiles, env templates
docs/           architecture, decision records (ADRs), runbook, case study
.github/workflows/  typecheck, lint, test, eval
```

Tooling: pnpm workspaces + Turborepo, strict `tsconfig`, `tsx` (dev), `tsup`
(build), Vitest, ESLint + typescript-eslint.

## 6. Components

### 6.1 Ingest (`packages/connectors`)

- OAuth per mailbox; refresh tokens encrypted at rest (see 6.6).
- New mail detected through Gmail watch → Pub/Sub **pull** subscription (no
  public endpoint), with a periodic `history` sync as a safety net.
- Parse MIME with `mailparser`; HTML converted to text; thread ID, message ID,
  headers kept. Output: `RawEmail` (in memory only).
- Idempotent per `(mailbox, messageId)`; retries with backoff in BullMQ.
- **Scope:** new mail from connect time, plus an optional backfill of the last
  N days (default 7). Spam and Promotions are skipped. The user's own sent
  messages in a thread are read (and sanitized) for context.

### 6.2 Sanitize (`packages/pii`) — the core of the project

**What counts as PII** (three classes, each treated differently):

| Class | Examples | Treatment |
|---|---|---|
| Direct identifiers | names, emails, phones, street addresses, IBAN/card, government IDs, account/order numbers, IPs, personal URLs | Replace with a stable token: `[PERSON_1]`, `[EMAIL_2]` |
| Quasi-identifiers | age, date of birth, city, employer, job title, nationality | **Generalize**: 47 → "in their 40s"; Rome → "a city in Italy" (or "a European city" at the strict level); exact date → month/year |
| Special categories (GDPR Art. 9) | health, religion, ethnicity, sexual orientation, political views, union membership | Replace with a category phrase: "[a health condition]" |

**Pipeline**

1. **Patterns** — regex + validators (`libphonenumber-js`, IBAN/Luhn checks).
2. **NER** — transformers.js `token-classification` with a multilingual model
   (starting point: `Xenova/distilbert-base-multilingual-cased-ner-hrl`) on CPU.
   Note: its output has no character offsets, so the package must align tokens
   back to the source text itself; this needs dedicated tests.
3. **Contextual LLM** — a small local model via the LLM layer (locality
   `local`), asked for structured spans of quasi-identifiers and special
   categories that steps 1–2 missed.
4. **Merge** overlapping spans (most specific wins), then tokenize/generalize.
5. **Tripwire** — rerun step 1 on the output; any hit fails the email closed.

**Rules**

- Tokens are consistent within a thread (`[PERSON_1]` is always the same
  person), so the LLM can still reason about who said what.
- Generalization strictness is an org setting (`standard` | `strict`).
- **Fail closed:** if any detector errors or times out, the email is not sent
  to a cloud model. If the org has a local analyze model configured, that
  model processes it; otherwise it is marked `needs_review`. In v1
  `needs_review` is only a status and a Gmail label; the user reads the email
  in Gmail. No review workflow in v1.
- The sender/recipient headers are tokenized too; the sender's **domain** and
  an internal/external flag are kept, because they drive priority.
- Organization names (companies, clients, suppliers) are not treated as PII on
  their own; an org-level allowlist can mark extra terms as always readable.
  A private person's employer is still generalized.

**Vault:** real↔token map per thread, encrypted with a per-org data key
(AES-256-GCM via `node:crypto`; data key wrapped by a master key from env, or a
KMS in production). Retained until 30 days after the thread's **last
activity** (configurable), so long threads keep consistent tokens. GDPR
delete removes vault entries immediately. After expiry, reveal and
rehydration show tokens instead of real values.

**Type-level guarantee:** `type SanitizedText = string & { __brand: "Sanitized" }`.
Only `packages/pii` can create it; every cloud-bound function accepts only it.

### 6.3 Understand (`packages/llm`)

- **Model registry** built on the AI SDK providers. Model IDs are
  `provider:model` strings, e.g. `deepseek:deepseek-flash`,
  `deepseek:deepseek-v4-pro`, `ollama:<model>`, `compat:<name>:<model>`.
- Each registry entry declares `locality: "local" | "cloud"`. The `sanitize`
  task must resolve to `local`; config validation fails startup otherwise.
- **Per-org, per-task config:**
  ```ts
  llm: { sanitize: "ollama:…", analyze: "deepseek:deepseek-flash", draft: "deepseek:deepseek-v4-pro" }
  ```
- Tasks (each a typed function taking `SanitizedText`):
  - `analyze` → `EmailInsight`: `category` (fixed enum, org-extensible),
    `priority` (1–4), `summary`, `actionItems[]`, `deadlines[]`,
    `needsReply`, `confidence`.
  - `draftReply` → reply text in the thread's language, using tokens.
  - `digest` → morning summary over the day's insights.
- Structured output via `generateText` + `Output.object({ schema })`; on schema
  failure retry once, then mark `needs_review`.
- Every call recorded in `model_runs`: model, tokens, cost, latency, outcome.
- **Prompt-injection stance:** email content is untrusted. The model has no
  tools and cannot act; its output is only schema-checked data; categories
  come from a fixed list; drafts are never sent automatically.

### 6.4 Act (worker)

- Apply Gmail labels from the category/priority (label names configurable).
- Create a **draft** reply in the thread when `needsReply`; tokens are
  rehydrated from the vault **only** in the draft written to the owner's own
  mailbox.
- Morning digest to each user at their chosen time (rehydrated for them),
  **inserted** into their own inbox via the Gmail API rather than sent, so no
  send scope is needed and "never auto-send" holds.
- Outbound webhooks (Slack, ticketing, CRM) — later phase; payloads sanitized
  unless the org explicitly allows otherwise.

### 6.5 Storage (`packages/db`)

Postgres + Drizzle, pgvector, row-level security on `org_id`.

Tables (first cut): `orgs`, `users`, `memberships(role)`, `mailboxes`
(encrypted OAuth tokens), `messages` (provider IDs, thread ID, **sanitized**
text, content hash), `insights`, `pii_vault`, `model_runs`, `audit_log`,
`eval_runs`, `pilot_labels`. pgvector and embeddings are deferred until a
search / similar-thread feature needs them.

**Raw email bodies are not stored.** They are fetched, sanitized and dropped;
the provider message ID is kept so the original can be opened in Gmail.

### 6.6 API, web, auth (`apps/api`, `apps/web`)

- Fastify REST API, Zod-validated; Next.js dashboard (inbox insights, digest
  history, model/cost view, settings, audit log).
- Sign-in with Google; orgs with roles `owner`, `admin`, `member`.
- The dashboard shows sanitized text by default; **"reveal"** is
  permission-checked and written to `audit_log`.

### 6.7 Trust and compliance

- Audit log for reveals, config changes, mailbox connects, exports, deletes.
- GDPR: per-user export and delete; scheduled retention jobs.
- Logs via `pino` with redaction; traces (OpenTelemetry → self-hosted Langfuse)
  carry sanitized text only.
- Secrets only from env / secret store; OAuth tokens and vault encrypted.

### 6.8 Evaluation (`packages/eval`)

- **Synthetic corpus** with ground-truth PII spans, generated from templates
  plus LLM paraphrasing, covering all three PII classes, multiple languages,
  threads, signatures and quoted replies. No real personal data in the repo.
- **Metrics:** PII recall and precision per class; insight accuracy (category,
  priority, needsReply); draft quality spot-checks; cost and latency per email.
- **Targets (initial, revisable):** direct-identifier recall ≥ 99%,
  quasi/special recall ≥ 95%, precision ≥ 85%.
- **Model comparison:** the same corpus run across configured models, output as
  a table for the README. Runs in CI on a small subset; full run on demand.
- Vitest for unit/integration tests; promptfoo optional for prompt regression.
- **Pilot measurement (phase 7):** a dashboard page where an org admin labels
  a small sample of their own emails (PII spans, category). Labels stay in the
  client's database; only aggregate metrics leave, for the case study.

### 6.9 Deployment (`infra/`)

- `docker compose up` brings up: `api`, `worker`, `web`, `postgres` (pgvector),
  `redis`, `ollama`, optional `langfuse`.
- One `.env` per client; documented runbook (setup, Google app creation,
  key rotation, backup/restore, upgrading).
- GitHub Actions: typecheck, lint, test, eval subset on every PR.

### 6.10 The story (`README.md`, `docs/case-study.md`)

Written like a client engagement: problem, constraints, architecture, privacy
approach, measured results, model comparison table, trade-offs, what's next.
Mermaid diagrams and a short demo video.

## 7. Build phases

| Phase | Delivers | Done when |
|---|---|---|
| 0 Foundation | monorepo, `core`, config schema, CI | `pnpm build test lint` green in CI |
| 1 PII | `packages/pii` + synthetic corpus + PII eval | targets met on the corpus, tripwire tested |
| 2 Gmail ingest | connectors, worker stages 1–2 on own Gmail | new mail arrives sanitized in Postgres |
| 3 Understand | `packages/llm`, registry, `analyze` | insights stored; DeepSeek and one local model both pass eval |
| 4 Act | labels, drafts, digest | author uses it daily on own Gmail for a week |
| 5 Product | API, web, auth, orgs, audit, reveal | a second user in an org can sign in and see only their org |
| 6 Deploy | compose stack, runbook | fresh server to running in under 30 minutes by following the runbook |
| 7 Client | company rollout, case study, model comparison | real-company pilot with measured results in the README |
| Later | Outlook, webhooks, attachments | — |

## 8. Decisions by the author

- TypeScript / JS ecosystem as much as possible.
- An LLM does the understanding; **DeepSeek** by default; **any LLM** must be
  usable.
- PII sanitization is central, including contextual identifiers.
- Used by a real company and on the author's own Gmail.

## 8a. Defaults accepted by the author (2026-12-25)

- **Visibility:** users see only their own mailbox plus mailboxes explicitly
  shared with them (e.g. support@). Admins see aggregates and settings, never
  other members' content or reveals. RLS is per org **and** per mailbox grant.
- **Company setup:** Google Workspace; each employee connects their own
  mailbox via OAuth consent (no domain-wide delegation in v1); DeepSeek
  (cloud) receives sanitized text only.
- **Sizing target:** CPU-only server, ~20 mailboxes, ~2,000 emails/day,
  labels applied within 5 minutes of arrival.
- **Languages:** English and Italian first; eval targets apply per language.
- **Timeline:** no fixed deadline; phases built in order.

## 9. Calls made in this design (author to confirm)

- What it does: labels, drafted replies, morning digest; never auto-sends.
- Vercel AI SDK as the base of the LLM layer.
- Generalize quasi-identifiers rather than delete them.
- Raw email bodies not stored; vault retention 30 days by default.
- One stack per client rather than a shared SaaS.
- Gmail first; Outlook later.
- Fastify (API), Next.js (web), Drizzle (ORM), BullMQ (queue).
- The initial eval targets in 6.8.
- Mail scope (new + 7-day backfill, skip spam/promotions), sender domain kept,
  org names readable, vault retention tied to thread activity, `needs_review`
  as a status only, digest inserted not sent, embeddings deferred, in-client
  pilot labeling.

## 10. Left to the builder

- Exact local models for NER and contextual detection (benchmark candidates).
- Auth library choice, as long as it gives Google sign-in and org roles.
- Prompt wording; label naming; dashboard layout.
- Token alignment algorithm for NER output.
- Exact AI SDK registry API usage (verify against current docs).
