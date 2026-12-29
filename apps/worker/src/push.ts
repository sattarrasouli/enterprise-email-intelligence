import {
  type GmailClient,
  parseNotification,
  type PullMessage,
  type PullSubscription,
  subscriptionErrorCode,
} from "@eei/connectors";
import { type Db, getDataKey, getMailbox, type MailboxRef, withOrg } from "@eei/db";
import type { Logger } from "./log.js";
import { toSafeError } from "./safe-error.js";
import { withTimeout } from "./timeout.js";

const PUSH_JOB = "push";
const WATCH_JOB = "watch";
/** While Redis is away its calls wait instead of failing, and Pub/Sub would never hear of it. */
const HANDLE_TIMEOUT_MS = 10_000;
/** Google recommends daily. A watch lasts 7 days, so several renewals in a row may fail. */
const RENEW_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 60 * 60 * 1000;

export interface PushDeps {
  subscription: PullSubscription;
  mailboxIdFor(email: string): Promise<MailboxRef | null>;
  enqueueSync(ref: MailboxRef): Promise<void>;
  logger: Logger;
}

/**
 * Queues a sync for every notification about a known mailbox. The history ID in it is ignored: the
 * sync continues from its own cursor. Whatever goes wrong here, polling finds the same mail.
 */
export function startPush(deps: PushDeps): { stop(): Promise<void> } {
  const { subscription, logger } = deps;
  const running = new Set<Promise<void>>();
  let stopping = false;

  /** Returns once the notification may be acked. */
  async function handle(message: PullMessage): Promise<void> {
    const notification = parseNotification(message.data);
    // Neither case gets better by delivering the notification again.
    if (!notification) return logger.warn({ job: PUSH_JOB, outcome: "ignored", code: "malformed" });
    const ref = await deps.mailboxIdFor(notification.emailAddress);
    if (!ref) return logger.warn({ job: PUSH_JOB, outcome: "ignored", code: "unknown_mailbox" });
    if (stopping) throw new Error("stopping");
    await deps.enqueueSync(ref);
  }

  async function answer(message: PullMessage): Promise<void> {
    try {
      await withTimeout(handle(message), HANDLE_TIMEOUT_MS);
    } catch (error) {
      if (!stopping) logger.warn({ job: PUSH_JOB, outcome: "failed", code: toSafeError(error).code });
      return message.nack();
    }
    message.ack();
  }

  const logError = (error: unknown) =>
    logger.error({ job: PUSH_JOB, outcome: "subscription_error", code: subscriptionErrorCode(error) });

  // Both stay attached after stop(): an error without a listener crashes the process.
  subscription.on("error", logError);
  subscription.on("close", () => {
    if (!stopping) logger.error({ job: PUSH_JOB, outcome: "subscription_closed" });
  });
  subscription.on("message", (message) => {
    if (stopping) return message.nack();
    const answered = answer(message).finally(() => running.delete(answered));
    running.add(answered);
  });

  return {
    async stop() {
      stopping = true;
      await Promise.all([subscription.close().catch(logError), ...running]);
    },
  };
}

export interface WatchDeps {
  db: Db;
  masterKey: Buffer;
  clientFor(refreshToken: string): GmailClient;
  topic: string;
  logger: Logger;
  now(): Date;
}

export interface Watches {
  /** Call after every sync. Starts or renews the mailbox's watch if it is due, without making the caller wait. */
  ensure(ref: MailboxRef): void;
  /** Resolves when no request is in progress. */
  idle(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Keeps Gmail announcing changes of the synced mailboxes. The syncs are the clock, so new mailboxes and
 * restarts need no schedule of their own, and what is due is only kept in memory.
 */
export function createWatches(deps: WatchDeps): Watches {
  const { db, masterKey, logger } = deps;
  const known = new Map<string, { connectionVersion: number; dueAt: number }>();
  const running = new Map<string, Promise<void>>();
  let stopped = false;

  async function renewIfDue({ orgId, mailboxId }: MailboxRef): Promise<void> {
    const mailbox = await withOrg(db, orgId, async (tx) => getMailbox(tx, mailboxId, await getDataKey(tx, masterKey)));
    if (stopped || mailbox?.status !== "active") return;
    const { connectionVersion } = mailbox;
    const last = known.get(mailboxId);
    const now = deps.now().getTime();
    // Losing access also ends the watch, so a reconnected mailbox needs a new one.
    if (last?.connectionVersion === connectionVersion && now < last.dueAt) return;

    known.set(mailboxId, { connectionVersion, dueAt: now + RETRY_MS });
    await deps.clientFor(mailbox.refreshToken).watch(deps.topic);
    known.set(mailboxId, { connectionVersion, dueAt: now + RENEW_MS });
    logger.info({ job: WATCH_JOB, mailboxId, outcome: "watching" });
  }

  const idle = async () => void (await Promise.all(running.values()));
  return {
    ensure(ref) {
      const { mailboxId } = ref;
      if (stopped || running.has(mailboxId)) return;
      running.set(
        mailboxId,
        renewIfDue(ref)
          // Also for auth_revoked: the next sync finds out by itself and marks the mailbox.
          .catch((error: unknown) =>
            logger.warn({ job: WATCH_JOB, mailboxId, outcome: "failed", code: toSafeError(error).code }),
          )
          .finally(() => running.delete(mailboxId)),
      );
    },
    idle,
    stop() {
      stopped = true;
      return idle();
    },
  };
}
