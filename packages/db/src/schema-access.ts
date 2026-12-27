import { foreignKey, index, pgTable, primaryKey, text, unique, uuid } from "drizzle-orm/pg-core";
import { createdAt, currentOrgPolicy, id, mailboxes, orgId, timestamptz, users } from "./schema.js";

/** A signed-in browser. The cookie holds the token; only its hash is here. */
export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    orgId: orgId(),
    userId: uuid("user_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("sessions_token_hash_unique").on(t.tokenHash),
    index("sessions_expires_index").on(t.expiresAt),
    foreignKey({
      name: "sessions_user_fk",
      columns: [t.orgId, t.userId],
      foreignColumns: [users.orgId, users.id],
    }).onDelete("cascade"),
    currentOrgPolicy("sessions_current_org", t.orgId),
  ],
);

/** A mailbox shared with somebody besides its owner, such as support@. */
export const mailboxGrants = pgTable(
  "mailbox_grants",
  {
    orgId: orgId(),
    mailboxId: uuid("mailbox_id").notNull(),
    userId: uuid("user_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.mailboxId, t.userId] }),
    foreignKey({
      name: "mailbox_grants_mailbox_fk",
      columns: [t.orgId, t.mailboxId],
      foreignColumns: [mailboxes.orgId, mailboxes.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "mailbox_grants_user_fk",
      columns: [t.orgId, t.userId],
      foreignColumns: [users.orgId, users.id],
    }).onDelete("cascade"),
    currentOrgPolicy("mailbox_grants_current_org", t.orgId),
  ],
);
