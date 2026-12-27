import type { GmailClient } from "@eei/connectors";
import {
  type Db,
  getDataKey,
  getMailbox,
  getOrgSettings,
  type Mailbox,
  type MailboxRef,
  markNeedsReauth,
  withOrg,
} from "@eei/db";
import type { OrgSettings } from "@eei/core";
import { toSafeError } from "./safe-error.js";

export interface AccessDeps {
  db: Db;
  masterKey: Buffer;
  clientFor(refreshToken: string): GmailClient;
}

export type OpenedMailbox = { mailbox: Mailbox; settings: OrgSettings; dataKey: Buffer };

/** Null when the mailbox is gone or needs a new consent. */
export async function openActiveMailbox(deps: AccessDeps, ref: MailboxRef): Promise<OpenedMailbox | null> {
  return withOrg(deps.db, ref.orgId, async (tx) => {
    const dataKey = await getDataKey(tx, deps.masterKey);
    const mailbox = await getMailbox(tx, ref.mailboxId, dataKey);
    return mailbox?.status === "active" ? { mailbox, settings: await getOrgSettings(tx), dataKey } : null;
  });
}

/** Calls Gmail for the mailbox, and marks the mailbox if its owner has to connect it again. */
export async function withGmail<T>(
  deps: AccessDeps,
  ref: MailboxRef,
  mailbox: Mailbox,
  use: (gmail: GmailClient) => Promise<T>,
): Promise<T> {
  try {
    return await use(deps.clientFor(mailbox.refreshToken));
  } catch (error) {
    const safe = toSafeError(error);
    if (safe.code === "auth_revoked") {
      // If this write fails, the next sync gets the same refusal and marks the mailbox.
      await withOrg(deps.db, ref.orgId, (tx) =>
        markNeedsReauth(tx, ref.mailboxId, mailbox.connectionVersion),
      ).catch(() => {});
    }
    throw safe;
  }
}
