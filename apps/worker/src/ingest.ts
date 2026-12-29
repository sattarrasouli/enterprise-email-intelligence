import { createHmac } from "node:crypto";
import { type GmailClient, type GmailMessage, isOwnDigest, parseGmailMessage } from "@eei/connectors";
import type { RawEmail } from "@eei/core";
import {
  type Db,
  finishIfStored,
  getDataKey,
  getMailbox,
  insertNeedsReview,
  insertSanitized,
  loadTokens,
  lockThread,
  type Mailbox,
  markNeedsReauth,
  removePending,
  type ReviewReason,
  saveTokens,
  withOrg,
} from "@eei/db";
import type { Sanitizer } from "@eei/pii";
import type { IngestJob } from "./queues.js";
import { SafeError, type SafeErrorCode, toSafeError } from "./safe-error.js";
import type { Sorted, Sorter } from "./sort.js";

const SKIPPED_LABELS = new Set(["SPAM", "TRASH", "DRAFT", "CHAT", "CATEGORY_PROMOTIONS"]);

/** Not the message's fault: it stays pending, and a later sync queues it again. */
const KEEPS_PENDING: ReadonlySet<SafeErrorCode> = new Set(["auth_revoked", "fetch_failed", "rate_limited"]);
/** The same message would fail the same way again. */
const NOT_RETRIED: ReadonlySet<SafeErrorCode> = new Set(["tripwire", "invalid_input", "parse_failed"]);

export interface IngestDeps {
  db: Db;
  masterKey: Buffer;
  clientFor(refreshToken: string): GmailClient;
  sanitizer: Sanitizer;
  /** Sorts what cannot be sanitized. */
  sort?: Sorter | undefined;
}

export type IngestOutcome = "stored" | "needs_review" | "skipped";

/** False when a failure with this code must leave the message pending, however often it happened. */
export const endsInReview = (code: SafeErrorCode): boolean => !KEEPS_PENDING.has(code);

/**
 * Fetches one message, sanitizes it in memory and stores the result. Rejects only with a
 * `SafeError`, which means "try again". A message that cannot be sanitized is stored as
 * `needs_review` without content, after the last attempt or at once if retrying cannot help.
 */
export async function ingestMessage(
  deps: IngestDeps,
  job: IngestJob,
  attempt: { isLast: boolean },
): Promise<IngestOutcome> {
  let threadId: string | undefined;
  let email: RawEmail | undefined;
  try {
    const start = await openMailbox(deps, job);
    if (!start) return "skipped";

    const message = await fetchMessage(deps, job, start.mailbox);
    if (
      !message ||
      message.labelIds.some((label) => SKIPPED_LABELS.has(label)) ||
      isOwnDigest(message.raw, start.dataKey, job.mailboxId)
    ) {
      await withOrg(deps.db, job.orgId, (tx) => removePending(tx, job.mailboxId, job.messageId));
      return "skipped";
    }
    threadId = message.threadId;

    email = await parseGmailMessage(job.mailboxId, message);
    await sanitizeAndStore(deps, job, email, start.dataKey);
    return "stored";
  } catch (error) {
    const safe = toSafeError(error);
    if (!endsInReview(safe.code) || !(attempt.isLast || NOT_RETRIED.has(safe.code))) throw safe;
    const sorted = email && (await deps.sort?.(job.orgId, email));
    await storeNeedsReview(deps.db, job, { reason: reviewReason(safe.code), threadId, sorted });
    return "needs_review";
  }
}

/** Uses its own transaction: the one that failed is rolled back. Rejects only with a `SafeError`. */
async function storeNeedsReview(
  db: Db,
  { orgId, mailboxId, messageId }: IngestJob,
  { reason, threadId, sorted }: { reason: ReviewReason; threadId: string | undefined; sorted: Sorted | null | undefined },
): Promise<void> {
  try {
    await withOrg(db, orgId, (tx) =>
      insertNeedsReview(tx, {
        mailboxId, messageId, reason, ...(threadId !== undefined && { threadId }), ...(sorted && { sorted }),
      }),
    );
  } catch (error) {
    throw toSafeError(error);
  }
}

/** Null when there is nothing to do: already stored, or the mailbox is gone or needs a new consent. */
async function openMailbox(
  { db, masterKey }: IngestDeps,
  { orgId, mailboxId, messageId }: IngestJob,
): Promise<{ mailbox: Mailbox; dataKey: Buffer } | null> {
  return withOrg(db, orgId, async (tx) => {
    if (await finishIfStored(tx, mailboxId, messageId)) return null;
    const dataKey = await getDataKey(tx, masterKey);
    const mailbox = await getMailbox(tx, mailboxId, dataKey);
    return mailbox?.status === "active" ? { mailbox, dataKey } : null;
  });
}

/** Null when the message no longer exists in Gmail. */
async function fetchMessage(deps: IngestDeps, job: IngestJob, mailbox: Mailbox): Promise<GmailMessage | null> {
  try {
    return await deps.clientFor(mailbox.refreshToken).getMessage(job.messageId);
  } catch (error) {
    const safe = toSafeError(error);
    if (safe.code === "not_found") return null;
    if (safe.code === "auth_revoked") {
      // If this write fails, the next sync gets the same refusal and marks the mailbox. Reporting the
      // database error instead would let the last attempt write the message off.
      await withOrg(deps.db, job.orgId, (tx) =>
        markNeedsReauth(tx, job.mailboxId, mailbox.connectionVersion),
      ).catch(() => {});
    }
    throw safe;
  }
}

/** One transaction holding the thread's lock, so the row and the tokens it uses are saved together. */
async function sanitizeAndStore(deps: IngestDeps, job: IngestJob, email: RawEmail, dataKey: Buffer): Promise<void> {
  const { mailboxId, threadId } = email;
  await withOrg(deps.db, job.orgId, async (tx) => {
    await lockThread(tx, mailboxId, threadId);
    const tokens = await loadTokens(tx, mailboxId, threadId, dataKey);
    const result = await deps.sanitizer.sanitize(email, tokens);
    if (!result.ok) throw new SafeError(result.reason);
    await insertSanitized(tx, result.email, contentHash(email, dataKey));
    await saveTokens(tx, mailboxId, threadId, tokens, dataKey);
  });
}

/** Keyed: a plain hash would let anyone who can read the table confirm a guess of the content. */
function contentHash(email: RawEmail, dataKey: Buffer): string {
  // The parser removes NUL from both, so it separates them unambiguously.
  return createHmac("sha256", dataKey).update(`${email.subject}\0${email.text}`).digest("hex");
}

function reviewReason(code: SafeErrorCode): ReviewReason {
  switch (code) {
    case "invalid_input":
    case "detector_failed":
    case "detector_timeout":
    case "tripwire":
    case "parse_failed":
      return code;
    default:
      return "internal";
  }
}
