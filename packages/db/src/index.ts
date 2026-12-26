export { createDb, type Db, migrateDb, type OrgTx, withOrg } from "./client.js";
export { DbError } from "./errors.js";
export {
  advanceCursor,
  findMailboxByEmail,
  getMailbox,
  listActiveMailboxes,
  type Mailbox,
  type MailboxRef,
  markBackfilled,
  markNeedsReauth,
  upsertMailbox,
} from "./mailboxes.js";
export {
  finishIfStored,
  insertNeedsReview,
  insertNeedsReviewIfPending,
  insertSanitized,
  messageExists,
  retryReviewed,
} from "./messages.js";
export { addPending, listPending, removePending } from "./pending.js";
export type { ReviewReason } from "./schema.js";
export { checkDatabase, type DatabaseCheck, type MailboxOverview, mailboxStatus } from "./status.js";
export { createOrg, getDataKey, listOrgIds, loadTokens, lockThread, saveTokens } from "./vault.js";
