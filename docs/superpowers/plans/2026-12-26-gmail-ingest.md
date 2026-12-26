# Gmail Ingest Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** New mail in a connected Gmail mailbox arrives sanitized in Postgres, with no raw text stored, queued or logged.

**Architecture:** `@eei/connectors` turns Gmail API responses into in-memory `RawEmail`. `@eei/db` stores mailboxes, sanitized messages and the sealed token vault under row-level security. `apps/worker` polls Gmail history on a schedule, queues one ID-only BullMQ job per message, and runs fetch → parse → sanitize → store inside that job. Pub/Sub pull is an optional trigger for the same sync.

**Tech Stack:** `@googleapis/gmail` 22, `google-auth-library` 11, `@google-cloud/pubsub` 6, `mailparser` 3, `html-to-text` 10, `drizzle-orm` 0.45 + `drizzle-kit` 0.31, `pg` 8, `bullmq` 6 + `ioredis` 6, `pino` 10, on the existing Node 24 / pnpm / Turborepo / Vitest setup.

**Spec:** `docs/superpowers/specs/2026-12-25-email-intelligence-design.md` (sections 3, 5, 6.1, 6.2, 6.5, 6.7, phase 2 of 7, 8a)

## Global Constraints

- Existing repo rules hold: ESM only, strict TS, package template of `packages/pii`, files under 500 lines, Zod at every boundary.
- Raw email content (body, subject, addresses, filenames) exists only in worker memory. It never enters Postgres, Redis, logs, or an error message. The mailbox owner's own address is stored as account data but never logged.
- Fail closed: a message that cannot be sanitized is stored as `needs_review` with a reason code and no text.
- PII detection is local only; the worker calls `assertSanitizeIsLocal()` before connecting to anything.
- OAuth scope is exactly `https://www.googleapis.com/auth/gmail.readonly`. Phase 4 will ask for `gmail.modify` with a new consent.
- Scope of mail: new mail from connect time, plus backfill of `BACKFILL_DAYS` (default 7, 0 disables). Skip labels `SPAM`, `TRASH`, `DRAFT`, `CHAT`, `CATEGORY_PROMOTIONS`. Keep `SENT`.
- Ingest is idempotent per `(mailbox, provider message ID)`.
- No public inbound endpoint: polling and Pub/Sub **pull** only.
- Commits: branch `EEI-2-gmail-ingest`, subject `EEI-2: <subject>`, no `Co-Authored-By`.

## Decisions made here

- **No `users`, `memberships` or per-mailbox grants yet.** They need sign-in, so they come with phase 5. Phase 2 enforces RLS per org.
- **Connecting a mailbox is a CLI command** (`mailbox:connect`), because the API and web app are phase 5.
- **Polling is the primary path** (every 2 minutes, inside the 5-minute target). Pub/Sub only lowers latency and is off unless configured.
- **Attachments** are appended to the text as `Attachment: <filename> (<mime type>)`, one per line, so filenames pass through the same detectors. Underscores in filenames become spaces, because name matching treats `_` as a word character.
- **Per-thread locking:** sanitize and store run in one transaction holding a Postgres advisory lock on the thread, so parallel messages cannot give one token two meanings.

## Review Focus

1. **A failing job leaks content through its error.** BullMQ stores error messages and stacks in Redis. Only fixed codes may get there. Pinned in Task 5.
2. **Worker offline longer than Gmail keeps history** (HTTP 404 on `history.list`; usually about a week, sometimes hours). Mail from the gap must still arrive. Pinned in Task 4.
3. **Access revoked or refresh token expired** (`invalid_grant`; test-mode Google apps commonly hit this). The mailbox becomes `needs_reauth` and stops syncing; other mailboxes continue. Pinned in Task 4.
4. **Ollama down during ingest.** Messages retry, then become `needs_review`; none is lost or stored unsanitized. Pinned in Task 5.
5. **Awkward real mail:** HTML-only, missing `From`, non-UTF-8 charset, very long body, tracking links with an address in the query string. Pinned in Task 2.

## File Structure

```
packages/db/          schema, migrations, withOrg, repositories
packages/connectors/  gmail client, history sync, MIME parsing, OAuth, Pub/Sub pull
apps/worker/          config, queues, sync job, ingest job, CLI, entry point
scripts/with-test-services.sh   throwaway Postgres + Redis for local tests
```

---

### Task 1: `@eei/db` — schema, RLS and repositories

**Files:**
- Create: `packages/db/{package.json,tsconfig.json,tsup.config.ts,vitest.config.ts,drizzle.config.ts}`, `packages/db/src/{schema,client,mailboxes,messages,vault,index}.ts`, `packages/db/src/testing.ts`, `packages/db/migrations/`, `scripts/with-test-services.sh`
- Modify: `pnpm-workspace.yaml` (add `apps/*`), `turbo.json` (pass through `EEI_TEST_DATABASE_URL`, `EEI_TEST_REDIS_URL`, `CI`), root `package.json` (`"test:local": "scripts/with-test-services.sh pnpm test"`), `.github/workflows/ci.yml` (Postgres and Redis `services` on the `check` job, both env vars set)
- Test: `packages/db/src/{rls,mailboxes,messages,vault}.test.ts`

**Interfaces:**
- Consumes: `SanitizedEmail`, `SanitizedAddress` from `@eei/core`; `ThreadTokens`, `sealTokens`, `openTokens`, `generateDataKey`, `wrapDataKey`, `unwrapDataKey` from `@eei/pii`.
- Produces:
  - `createDb(url: string): Db` and `Db.close(): Promise<void>`; `migrateDb(url: string): Promise<void>`
  - `withOrg<T>(db: Db, orgId: string, fn: (tx: OrgTx) => Promise<T>): Promise<T>`
  - `createOrg(db: Db, name: string, masterKey: Buffer): Promise<{ orgId: string }>`; `getDataKey(tx: OrgTx, masterKey: Buffer): Promise<Buffer>`
  - `type MailboxRef = { orgId: string; mailboxId: string }`; `listActiveMailboxes(db: Db): Promise<MailboxRef[]>`
  - `upsertMailbox(tx, { email, refreshToken, historyId }, dataKey): Promise<{ mailboxId: string }>`
  - `getMailbox(tx, mailboxId, dataKey): Promise<{ mailboxId: string; email: string; refreshToken: string; historyId: string; status: "active" | "needs_reauth"; backfilledAt: Date | null; lastSyncedAt: Date | null } | null>`
  - `advanceCursor(tx, mailboxId, historyId: string, syncedAt: Date): Promise<void>`; `markBackfilled(tx, mailboxId): Promise<void>`; `markNeedsReauth(tx, mailboxId): Promise<void>`
  - `messageExists(tx, mailboxId, providerMessageId): Promise<boolean>`
  - `insertSanitized(tx, email: SanitizedEmail, contentHash: string): Promise<void>`
  - `insertNeedsReview(tx, { mailboxId, messageId, threadId?, reason: ReviewReason }): Promise<void>`, with `type ReviewReason = "invalid_input" | "detector_failed" | "detector_timeout" | "tripwire" | "fetch_failed" | "parse_failed" | "internal"`
  - `lockThread(tx, mailboxId, threadId): Promise<void>`; `loadTokens(tx, mailboxId, threadId, dataKey): Promise<ThreadTokens>` (empty when absent); `saveTokens(tx, mailboxId, threadId, tokens, dataKey): Promise<void>`
  - From `@eei/db/testing`: `createTestDb(): Promise<{ db: Db; url: string; drop(): Promise<void> }>`

**Schema** (UUID keys, `org_id` on every table except `orgs`):

| Table | Columns beyond keys and timestamps |
|---|---|
| `orgs` | `name`, `wrapped_data_key` |
| `mailboxes` | `provider` = `gmail`, `email`, `sealed_refresh_token`, `history_id` bigint, `status`, `backfilled_at`, `last_synced_at`; unique `(org_id, email)` |
| `messages` | `mailbox_id`, `provider_message_id`, `provider_thread_id` nullable, `status` `sanitized` \| `needs_review`, `review_reason`, `from`/`to`/`cc` jsonb, `subject`, `text`, `labels` text[], `received_at`, `content_hash`; unique `(mailbox_id, provider_message_id)`; check: `needs_review` rows have null `subject`, `text`, `from`, `to`, `cc` |
| `pii_vault` | `mailbox_id`, `provider_thread_id`, `sealed_tokens`, `last_activity_at`; unique `(mailbox_id, provider_thread_id)` |
| `audit_log` | `action`, `subject_id`; `upsertMailbox` writes `mailbox.connected` |

- [ ] **Step 1: Write `scripts/with-test-services.sh`.** It makes a `mktemp -d` directory, runs `initdb` and starts Postgres on port 55432 and `redis-server` on 56379 (both bound to 127.0.0.1, started in parallel), exports the two `EEI_TEST_*` URLs, runs `"$@"`, then stops only those two processes and removes only that directory in an `EXIT` trap. Postgres binaries come from `pg_config --bindir`. It exits non-zero if a port is taken. It never touches the system Postgres on 5432.
- [ ] **Step 2: Write `createTestDb`.** Each call creates and migrates its own `eei_test_<random>` database, so test files run in parallel. With no `EEI_TEST_DATABASE_URL`, DB suites use `describe.skipIf`; when `CI` is set and the URL is missing it throws, so CI can never skip them silently.
- [ ] **Step 3: Write the failing tests**

```ts
it("hides one org's rows from another", async () => {
  const seen = await withOrg(db, orgB, (tx) => getMailbox(tx, mailboxOfA, keyB));
  expect(seen).toBeNull();
});
it("rejects writing a row for another org", async () => {
  await expect(withOrg(db, orgB, (tx) => tx.insert(mailboxes).values({ ...rowFor(orgA) }))).rejects.toThrow();
});
it("does not leak the org setting to the next pooled query", async () => {
  await withOrg(db, orgA, async () => {});
  const orgId = await currentOrgSetting(db); // select current_setting('app.org_id', true)
  expect(orgId || null).toBeNull();
});
it("never moves the cursor backwards", async () => {
  await advance("200"); await advance("150");
  expect((await read()).historyId).toBe("200");
});
it("keeps history ids beyond 2^53 exact", async () => {
  await advance("9007199254740993");
  expect((await read()).historyId).toBe("9007199254740993");
});
it("stores a message once", async () => { await insert(m); await insert(m); expect(await count()).toBe(1); });
it("stores no plaintext token values or refresh token", async () => {
  const dump = JSON.stringify(await rawRows(["pii_vault", "mailboxes"]));
  expect(dump).not.toContain("Marco Rossi");
  expect(dump).not.toContain("refresh-secret");
});
it("reconnecting a mailbox replaces its token and reactivates it", async () => {
  await markReauth(); await upsert({ refreshToken: "new", historyId: "1" });
  expect(await read()).toMatchObject({ status: "active", refreshToken: "new", historyId: "200" });
});
```

- [ ] **Step 4: Run** `scripts/with-test-services.sh pnpm --filter @eei/db test`. Expected: FAIL, modules missing.
- [ ] **Step 5: Implement.**
  - The migration creates role `eei_app NOLOGIN` if absent, grants it to `CURRENT_USER`, grants it DML on all tables, enables RLS on all tables, and adds a policy with `USING` and `WITH CHECK` of `org_id = nullif(current_setting('app.org_id', true), '')::uuid` (`id` for `orgs`).
  - `withOrg` opens a transaction, runs `set local role eei_app` and `select set_config('app.org_id', $1, true)`, then calls `fn`.
  - `listActiveMailboxes` is the only cross-org read; it runs as the table owner and returns IDs only.
  - The refresh token is sealed with the org data key using a new `sealSecret(plain: string, dataKey: Buffer, aad: string): string` / `openSecret(sealed, dataKey, aad): string` pair exported from `packages/pii/src/vault.ts` over its existing `seal`/`open`. AAD is `mailbox:<email>`.
  - The vault AAD is `<mailboxId>:<threadId>`. `lockThread` uses `pg_advisory_xact_lock(hashtextextended($1, 0))` on the same string.
  - Inserts use `on conflict do nothing`; `advanceCursor` uses `greatest(history_id, $1)`. Reconnecting keeps the existing cursor.
- [ ] **Step 6: Run** the Step 4 command. Expected: PASS. Then `pnpm typecheck && pnpm lint`.
- [ ] **Step 7: Commit** — `EEI-2: add database package with per-org row security`

### Task 2: MIME parsing to `RawEmail`

**Files:**
- Create: `packages/connectors/{package.json,tsconfig.json,tsup.config.ts,vitest.config.ts}`, `packages/connectors/src/{parse,text,index}.ts`
- Test: `packages/connectors/src/parse.test.ts`, `packages/connectors/src/text.test.ts` (inline synthetic MIME strings, invented people only)

**Interfaces:**
- Produces:
  - `type GmailMessage = { id: string; threadId: string; labelIds: string[]; internalDate: string; raw: string }` (`raw` is base64url)
  - `parseGmailMessage(mailboxId: string, m: GmailMessage): Promise<RawEmail>`; throws `ConnectorError("parse_failed")`
  - `class ConnectorError extends Error { code: "parse_failed" | "fetch_failed" | "rate_limited" | "not_found" | "history_expired" | "auth_revoked" }`, whose `message` is the code and which has no `cause`
  - `cleanText(s: string): string`; `MAX_TEXT_CHARS = 50_000`

- [ ] **Step 1: Write the failing tests**

```ts
it("prefers text/plain over text/html", ...);          // text is "plain body"
it("converts HTML-only mail to text", ...);             // contains "Ciao Giulia", no "<", no style/script content
it("decodes ISO-8859-1 quoted-printable", ...);         // contains "Perché"
it("uses internalDate, not the Date header", ...);      // receivedAt "2026-12-20T10:00:00.000Z"
it("flattens address groups in To and Cc", ...);
it("accepts a message with no From", ...);              // from.email "unknown@invalid"
it("lists attachments as text without their content", ...); // ends "Attachment: Marco Rossi CV.pdf (application/pdf)"
it("strips query strings and fragments from URLs", () => {
  expect(cleanText("see https://x.example/u?e=marco%40x.it#a now")).toBe("see https://x.example/u now");
});
it("cuts long text at whitespace, never inside a word", () => {
  const out = cleanText("a".repeat(49_990) + " marco.rossi@example.com tail");
  expect(out).toBe("a".repeat(49_990));
});
it("reports a parse failure without content", ...);     // String(err) and err.stack lack the subject text
```

- [ ] **Step 2: Run** `pnpm --filter @eei/connectors test`. Expected: FAIL.
- [ ] **Step 3: Implement** with `simpleParser(raw, { skipHtmlToText: true, skipTextToHtml: true })`, and `html-to-text` for HTML-only mail (skip images, keep link targets). Attachment lines are added after the length cut, so they always survive. The result is validated with `RawEmailSchema`.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** — `EEI-2: parse Gmail messages into raw emails`

### Task 3: Gmail client and OAuth

**Files:**
- Create: `packages/connectors/src/gmail/{client,errors,oauth}.ts`
- Test: `packages/connectors/src/gmail/{client,oauth}.test.ts`, against a local `node:http` fake of the Gmail endpoints

**Interfaces:**
- Consumes: `GmailMessage`, `ConnectorError` (Task 2).
- Produces:
  - `interface GmailClient`:
    - `getProfile(): Promise<{ email: string; historyId: string }>`
    - `listMessageIds(query: string): AsyncIterable<string>`
    - `listHistory(startHistoryId: string): Promise<{ addedIds: string[]; historyId: string }>`
    - `getMessage(id: string): Promise<GmailMessage>`
    - `watch(topic: string): Promise<{ expiresAt: Date }>`
  - `createGmailClient(o: { clientId: string; clientSecret: string; refreshToken: string; rootUrl?: string }): GmailClient`
  - `runOAuthFlow(o: { clientId: string; clientSecret: string; onUrl(url: string): void; signal?: AbortSignal }): Promise<{ refreshToken: string }>`
  - `GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly"`

- [ ] **Step 1: Write the failing tests**

```ts
it("follows every history page and returns unique added ids", ...);  // 2 pages, one duplicate → ["a","b","c"], final historyId
it("maps errors to codes", async () => {
  // history 404 → history_expired; message 404 → not_found; 429 and 403 rateLimitExceeded → rate_limited;
  // 401 and token endpoint invalid_grant → auth_revoked; 500 → fetch_failed
});
it("error text carries no token, address or response body", ...);
it("asks only for gmail.readonly, offline access and consent", ...); // auth URL params, plus PKCE S256 and state
it("rejects a callback with the wrong state", ...);
it("rejects when Google returns no refresh token", ...);
```

- [ ] **Step 2: Run** `pnpm --filter @eei/connectors test`. Expected: FAIL.
- [ ] **Step 3: Implement.** `history.list` uses `historyTypes: ["messageAdded"]`, `maxResults: 500`, and returns the `historyId` of the last page. `getMessage` uses `format: "raw"`. All responses are Zod-parsed. The OAuth flow listens on `127.0.0.1` with a random port and closes after one callback. Library retries are disabled; BullMQ owns retrying.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** — `EEI-2: add Gmail client and loopback OAuth`

### Task 4: Worker config and mailbox sync

**Files:**
- Create: `apps/worker/{package.json,tsconfig.json,tsup.config.ts,vitest.config.ts}`, `apps/worker/src/{config,queues,sync}.ts`
- Modify: `.env.example`
- Test: `apps/worker/src/{config,sync}.test.ts` (real test DB, fake `GmailClient`)

**Interfaces:**
- Consumes: Task 1 repositories, Task 3 `GmailClient`.
- Produces:
  - `loadWorkerConfig(env): WorkerConfig`, which is `AppConfig` plus `databaseUrl`, `redisUrl`, `google: { clientId, clientSecret }`, `backfillDays` (7), `syncIntervalMs` (120000), `ingestConcurrency` (2), `pubsub?: { topic, subscription }`. Env names: `DATABASE_URL`, `REDIS_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `BACKFILL_DAYS`, `SYNC_INTERVAL_MS`, `INGEST_CONCURRENCY`, `PUBSUB_TOPIC`, `PUBSUB_SUBSCRIPTION` (both or neither).
  - `type SyncJob = MailboxRef`; `type IngestJob = MailboxRef & { messageId: string }`
  - `type EnqueueIngest = (jobs: IngestJob[]) => Promise<void>`
  - `syncMailbox(deps: { db: Db; masterKey: Buffer; clientFor(refreshToken: string): GmailClient; enqueue: EnqueueIngest; backfillDays: number; now(): Date }, ref: MailboxRef): Promise<{ mode: "history" | "backfill" | "recovery" | "skipped"; queued: number }>`

- [ ] **Step 1: Write the failing tests**

```ts
it("backfills once, then uses history", ...);        // query contains "after:<epoch now-7d>"; second run mode "history"
it("skips backfill when BACKFILL_DAYS is 0", ...);   // no messages.list call, backfilledAt set
it("advances the cursor only after enqueue succeeds", ...); // enqueue throws → historyId unchanged
it("recovers from expired history", ...);            // history_expired → list after lastSyncedAt minus 1 day,
                                                     // cursor = profile historyId read BEFORE listing
it("marks the mailbox needs_reauth on auth_revoked", ...); // returns "skipped"; next run makes no Gmail call
it("rejects config with only one Pub/Sub variable", ...);  // ConfigError names the missing key only
```

- [ ] **Step 2: Run** `scripts/with-test-services.sh pnpm --filter @eei/worker test`. Expected: FAIL.
- [ ] **Step 3: Implement.** `loadWorkerConfig` extends `loadConfig` rather than adding required keys to it, so the eval still runs without a database. Gmail calls happen outside DB transactions. Label filtering happens in the ingest job, which sees the labels. Recovery with a null `lastSyncedAt` uses the backfill window.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** — `EEI-2: sync mailboxes through Gmail history`

### Task 5: Ingest job — fetch, sanitize, store

**Files:**
- Create: `apps/worker/src/{ingest,safe-error,log}.ts`
- Test: `apps/worker/src/{ingest,queue}.test.ts` (real DB and Redis; the pattern detector and stub detectors, no models)

**Interfaces:**
- Consumes: `parseGmailMessage`, `GmailClient`, Task 1 repositories, `Sanitizer` from `@eei/pii`, `IngestJob`.
- Produces:
  - `ingestMessage(deps: { db: Db; masterKey: Buffer; clientFor(refreshToken: string): GmailClient; sanitizer: Sanitizer }, job: IngestJob, attempt: { isLast: boolean }): Promise<"stored" | "needs_review" | "skipped">`
  - `class SafeError extends Error`, with `message` = code and `stack` = `"SafeError: <code>"`; `toSafeError(e: unknown): SafeError`
  - `createQueues(redisUrl: string)` in `queues.ts`: `sync` and `ingest` queues. Ingest options: `jobId` `<mailboxId>-<messageId>`, `attempts: 5`, exponential backoff from 5000 ms, `removeOnComplete: true`, `removeOnFail: true`
  - `createLogger(destination?)`: pino, whose only allowed fields are `orgId`, `mailboxId`, `messageId`, `job`, `outcome`, `code`, `count`, `ms`

- [ ] **Step 1: Write the failing tests**

```ts
it("stores sanitized text and no raw values anywhere", async () => {
  // mail from Marco Rossi with phone and IBAN
  const dump = JSON.stringify(await dumpAllTables());
  for (const v of ["Marco Rossi", "marco.rossi@example.com", "+39 02 1234 5678", IBAN]) expect(dump).not.toContain(v);
  expect(row.text).toContain("[PERSON_1]");
});
it("keeps tokens consistent across parallel messages of one thread", ...); // 5 at once; each token has one value
it("skips SPAM, TRASH, DRAFT, CHAT and CATEGORY_PROMOTIONS, keeps SENT", ...);
it("skips a message deleted before fetch", ...);                 // not_found → "skipped", no row
it("does not refetch a stored message", ...);                    // second run: zero Gmail calls
it("retries a detector failure, then stores needs_review", ...); // isLast false → throws SafeError, no row;
                                                                 // isLast true → row with detector_failed, text null
it("stores needs_review at once on tripwire and invalid_input", ...);
it("leaves the vault unchanged when sanitizing fails", ...);
it("puts only codes in Redis and logs when a job fails", async () => {
  // detector throws new Error("Marco Rossi +39 02 1234 5678"); scan every Redis key and captured log line
  expect(redisDump + logs).not.toMatch(/Marco|1234/);
});
```

- [ ] **Step 2: Run** `scripts/with-test-services.sh pnpm --filter @eei/worker test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Order: exists check → fetch → label filter → parse → transaction (`lockThread`, `loadTokens`, `sanitize`, insert, `saveTokens`). Fetching stays outside the transaction.
  - `contentHash` is HMAC-SHA256 of subject + text keyed with the org data key; a plain hash would let someone confirm guessed content.
  - Retryable: `detector_failed`, `detector_timeout`, `fetch_failed`, `rate_limited`, unknown errors. On the last attempt each ends as a `needs_review` row (`rate_limited` as `fetch_failed`, unknown as `internal`). `parse_failed` goes straight to `needs_review`. `auth_revoked` marks the mailbox and always throws, without a row.
  - Because failed jobs are removed, a message whose job died on `auth_revoked` is found again by the recovery listing: `markNeedsReauth` also clears `backfilled_at`, so the first sync after reconnecting lists from `last_synced_at` minus 1 day. Add a Task 4 style test for this: `it("picks up missed mail after reconnecting", ...)`.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** — `EEI-2: ingest messages through the sanitizer`

### Task 6: Worker process and mailbox CLI

**Files:**
- Create: `apps/worker/src/{detectors,main,cli}.ts`, `docs/runbook-gmail.md`
- Modify: root `package.json` (`worker`, `db:migrate`, `mailbox:connect`, `mailbox:status`), `README.md` (packages table, how to run, architecture status)
- Test: `apps/worker/src/{main,cli}.test.ts`

**Interfaces:**
- Consumes: everything above; `createRegistry` from `@eei/llm`; the detector factories from `@eei/pii`.
- Produces:
  - `startWorker(config: WorkerConfig, overrides?: { detectors?: Detector[]; clientFor?(refreshToken: string): GmailClient }): Promise<{ stop(): Promise<void> }>`
  - `mailbox:connect`: creates the single org on first run, runs OAuth, stores the mailbox with the profile's `historyId`
  - `mailbox:status`: per mailbox — ID, status, last sync, and message counts by status and review reason; no addresses or text

- [ ] **Step 1: Write the failing tests**

```ts
it("refuses to start with a cloud sanitize model", ...);         // LocalityError before any DB or Redis connection
it("refuses to start when a detector fails its probe", ...);     // names the detector only
it("end to end: a new message becomes a sanitized row", ...);    // startWorker with fake Gmail, wait for the row
it("stop() finishes the running job and closes connections", ...);
it("one mailbox failing to sync does not stop another", ...);
it("connect twice keeps one org and one mailbox", ...);
it("status prints counts and no email address", ...);
```

- [ ] **Step 2: Run** `scripts/with-test-services.sh pnpm --filter @eei/worker test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Detectors are patterns + NER + contextual LLM, each probed once at startup. One BullMQ job scheduler (`upsertJobScheduler`, every `syncIntervalMs`) queues a sync job per active mailbox, with `jobId` `sync-<mailboxId>` so syncs of one mailbox never overlap. `SIGINT`/`SIGTERM` call `stop()`.
- [ ] **Step 4: Write `docs/runbook-gmail.md`:** Google Cloud project, enable the Gmail API, consent screen (internal for a Workspace, test user for a personal account, and what `needs_reauth` means), Desktop OAuth client, `.env`, Ollama model, migrate, connect, start, check status.
- [ ] **Step 5: Run** `scripts/with-test-services.sh pnpm test && pnpm typecheck && pnpm lint && pnpm build`. Expected: all pass.
- [ ] **Step 6: Commit** — `EEI-2: add worker process and mailbox CLI`

### Task 7: Optional Pub/Sub trigger

**Files:**
- Create: `packages/connectors/src/gmail/pubsub.ts`, `apps/worker/src/push.ts`
- Modify: `apps/worker/src/main.ts`, `docs/runbook-gmail.md` (topic, pull subscription, publish rights for `gmail-api-push@system.gserviceaccount.com`)
- Test: `packages/connectors/src/gmail/pubsub.test.ts`, `apps/worker/src/push.test.ts`

**Interfaces:**
- Produces:
  - `parseNotification(data: Buffer): { emailAddress: string; historyId: string } | null`
  - `startPush(deps: { subscription: PullSubscription; mailboxIdFor(email: string): Promise<MailboxRef | null>; enqueueSync(ref: MailboxRef): Promise<void> }): { stop(): Promise<void> }`, where `PullSubscription` is the subset of the Pub/Sub `Subscription` used, so tests can fake it

- [ ] **Step 1: Write the failing tests**

```ts
it("queues a sync for a known mailbox, then acks", ...);
it("acks and ignores malformed payloads and unknown mailboxes", ...); // logs a code only
it("nacks when the queue is unavailable", ...);
it("renews the watch daily", ...);        // scheduler every 24 h calls watch(topic) per active mailbox
it("a failed watch does not stop polling", ...);
```

- [ ] **Step 2: Run** `scripts/with-test-services.sh pnpm --filter @eei/connectors --filter @eei/worker test`. Expected: FAIL.
- [ ] **Step 3: Implement.** The notification only triggers `syncMailbox`; its `historyId` is not used as the cursor. With no `pubsub` config nothing here is loaded.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** — `EEI-2: trigger sync from Pub/Sub pull`

### Task 8: Acceptance on the author's own Gmail

**Files:** Modify `README.md` (measured results: counts and latency only).

- [ ] **Step 1:** With the author, follow `docs/runbook-gmail.md` from a clean checkout; fix any step that does not work as written.
- [ ] **Step 2:** Connect the mailbox with `BACKFILL_DAYS=1`, start the worker, then send a test mail containing an invented name, phone and IBAN. Expected: a `sanitized` row within 5 minutes with none of the three values in it.
- [ ] **Step 3:** Stop Ollama, send another mail. Expected: `needs_review` with `detector_failed` or `detector_timeout`, and null text. Restart Ollama.
- [ ] **Step 4:** The author reads a sample of sanitized rows locally and notes missed PII by type. Nothing from the real mailbox enters the repo or this chat.
- [ ] **Step 5:** Record counts by status and median arrival-to-stored latency in the README. Commit — `EEI-2: record Gmail ingest results`
