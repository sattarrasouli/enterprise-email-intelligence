export { createDb, type Db, migrateDb, type OrgTx, withOrg, withUser } from "./client.js";
export { DbError } from "./errors.js";
export {
  advanceCursor,
  findMailboxByEmail,
  getOrgSettings,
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
export { createOrg, expireTokens, getDataKey, listOrgIds, loadTokens, loadTokensOfMessage, lockThread, rotateMasterKey, saveTokens } from "./vault.js";
export {
  countFailedRuns,
  getReceivedEmail,
  hasInsight,
  insertInsight,
  insertModelRun,
  listEarlier,
  listUnanalyzed,
  type ModelRun,
  retryUnanswered,
  SENT_LABEL,
  type StoredEmail,
} from "./insights.js";
export type { InsightStatus, ModelOutcome, ModelTask } from "./schema.js";
export {
  type ActionInput,
  type Digest,
  type DigestSource,
  getActionInput,
  getLatestDigest,
  hasOwnerReply,
  insertDigest,
  listForDigest,
  listUnacted,
  markDigestDelivered,
  openDigest,
  saveAction,
} from "./actions.js";
export type { DigestItem, DraftStatus } from "./schema.js";
export { AUDIT_ACTIONS, type AuditAction, type AuditEntry, type AuditRow, listAudit, writeAudit } from "./audit.js";
export * from "./dashboard.js";
export { type Role, ROLES } from "./schema.js";
export * from "./users.js";
export * from "./pilot.js";
