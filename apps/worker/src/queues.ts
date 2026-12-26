import type { MailboxRef } from "@eei/db";

/** Jobs carry IDs only: Redis never holds mail content. */
export type SyncJob = MailboxRef;
export type IngestJob = MailboxRef & { messageId: string };

/** Must tolerate repeats: a sync that fails part way queues the same messages again. */
export type EnqueueIngest = (jobs: IngestJob[]) => Promise<void>;
