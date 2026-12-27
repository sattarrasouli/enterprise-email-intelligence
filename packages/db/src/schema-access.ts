import { CATEGORIES, type Priority } from "@eei/core";
import { boolean, check, foreignKey, index, integer, pgTable, primaryKey, smallint, text, unique, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import {
  createdAt, currentOrgPolicy, id, mailboxes, mailboxPolicy, messages, orgId, timestamptz, users,
} from "./schema.js";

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

/** What a person says is right about one of their messages, to measure quality on real mail. No text. */
export const pilotLabels = pgTable(
  "pilot_labels",
  {
    messageId: uuid("message_id").primaryKey(),
    orgId: orgId(),
    mailboxId: uuid("mailbox_id").notNull(),
    category: text("category", { enum: CATEGORIES }).notNull(),
    priority: smallint("priority").$type<Priority>().notNull(),
    needsReply: boolean("needs_reply").notNull(),
    /** Counted in the stored text: names, numbers and addresses; then ages, places, health and the like. */
    hiddenDirect: integer("hidden_direct").notNull(),
    hiddenOther: integer("hidden_other").notNull(),
    /** Counted by the person: what is still readable and should not be, and what is hidden without need. */
    missedDirect: integer("missed_direct").notNull(),
    missedOther: integer("missed_other").notNull(),
    hiddenWrongly: integer("hidden_wrongly").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: "pilot_labels_message_fk",
      columns: [t.orgId, t.messageId],
      foreignColumns: [messages.orgId, messages.id],
    }).onDelete("cascade"),
    check(
      "pilot_labels_counts_check",
      sql`least(${t.missedDirect}, ${t.missedOther}, ${t.hiddenWrongly}) >= 0 and ${t.hiddenWrongly} <= ${t.hiddenDirect} + ${t.hiddenOther}`,
    ),
    mailboxPolicy("pilot_labels_current_org", t),
  ],
);
