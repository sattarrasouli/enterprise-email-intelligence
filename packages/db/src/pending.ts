import { and, asc, eq, sql } from "drizzle-orm";
import type { OrgTx } from "./client.js";
import { messages, pendingMessages } from "./schema.js";

/** Records messages that still have to be stored. Ignores ids already pending or stored. */
export async function addPending(tx: OrgTx, mailboxId: string, messageIds: string[]): Promise<void> {
  // One array parameter: a parameter per id would exceed Postgres's limit of 65,535.
  await tx.execute(sql`
    insert into ${pendingMessages} (mailbox_id, provider_message_id)
    select ${mailboxId}::uuid, found.id
    from unnest(${sql.param(messageIds)}::text[]) as found(id)
    where not exists (
      select from ${messages}
      where ${messages.mailboxId} = ${mailboxId}::uuid and ${messages.providerMessageId} = found.id
    )
    on conflict do nothing
  `);
}

/** Oldest first; ids added together are ordered by id. */
export async function listPending(tx: OrgTx, mailboxId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: pendingMessages.providerMessageId })
    .from(pendingMessages)
    .where(eq(pendingMessages.mailboxId, mailboxId))
    .orderBy(asc(pendingMessages.createdAt), asc(pendingMessages.providerMessageId));
  return rows.map((row) => row.id);
}

/** For messages that will not be stored; storing one removes its id already. */
export async function removePending(tx: OrgTx, mailboxId: string, messageId: string): Promise<void> {
  await tx
    .delete(pendingMessages)
    .where(and(eq(pendingMessages.mailboxId, mailboxId), eq(pendingMessages.providerMessageId, messageId)));
}
