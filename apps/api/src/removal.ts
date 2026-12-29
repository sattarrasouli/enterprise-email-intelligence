import { deleteMailbox, deleteUser, getDataKey, getMailbox, hasOtherOwner, listOwnedMailboxes, withOrg, writeAudit } from "@eei/db";
import type { ApiDeps } from "./context.js";
import { ApiError } from "./errors.js";

type Actor = { orgId: string; userId: string };

/** Deletes a mailbox with all data about it, then gives up our access to it at Google. */
export async function removeMailbox(deps: ApiDeps, actor: Actor, mailboxId: string): Promise<void> {
  const token = await withOrg(deps.db, actor.orgId, async (tx) => {
    const mailbox = await getMailbox(tx, mailboxId, await getDataKey(tx, deps.config.masterKey));
    await deleteMailbox(tx, mailboxId);
    await writeAudit(tx, { action: "mailbox.deleted", subjectId: mailboxId, actorId: actor.userId });
    return mailbox?.refreshToken;
  });
  if (token) await deps.google.revoke(token);
}

/** Deletes a person, their mailboxes and all data about them. The audit log keeps their ID, not their address. */
export async function removeUser(deps: ApiDeps, actor: Actor, userId: string): Promise<void> {
  const owned = await withOrg(deps.db, actor.orgId, async (tx) => {
    if (!(await hasOtherOwner(tx, userId))) throw new ApiError(409, "last_owner");
    return listOwnedMailboxes(tx, userId);
  });
  for (const { mailboxId } of owned) await removeMailbox(deps, actor, mailboxId);
  await withOrg(deps.db, actor.orgId, async (tx) => {
    if (!(await hasOtherOwner(tx, userId))) throw new ApiError(409, "last_owner");
    await writeAudit(tx, { action: "user.removed", subjectId: userId, actorId: actor.userId });
    await deleteUser(tx, userId);
  });
}
