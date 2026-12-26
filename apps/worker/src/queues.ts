import type { MailboxRef } from "@eei/db";

/** Jobs carry IDs only: Redis never holds mail content. */
export type SyncJob = MailboxRef;
export type IngestJob = MailboxRef & { messageId: string };

/** Must tolerate repeats: every sync queues all unfinished messages, also those whose job is still running. */
export type EnqueueIngest = (jobs: IngestJob[]) => Promise<void>;
