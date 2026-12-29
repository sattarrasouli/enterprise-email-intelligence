import { type Category, type EmailInsight, type Priority, type SanitizedAddress, type SanitizedText } from "@eei/core";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

export const MAILBOX_STATUSES = ["active", "needs_reauth"] as const;
export const MESSAGE_STATUSES = ["sanitized", "needs_review"] as const;
export const REVIEW_REASONS = [
  "invalid_input",
  "detector_failed",
  "detector_timeout",
  "tripwire",
  "fetch_failed",
  "parse_failed",
  "internal",
] as const;
export const INSIGHT_STATUSES = ["ok", "sorted", "needs_review"] as const;
export const MODEL_TASKS = ["analyze", "draft", "digest"] as const;
export const MODEL_OUTCOMES = ["ok", "invalid_output", "failed"] as const;
export type InsightStatus = (typeof INSIGHT_STATUSES)[number];
export type ModelTask = (typeof MODEL_TASKS)[number];
export type ModelOutcome = (typeof MODEL_OUTCOMES)[number];
export const DRAFT_STATUSES = ["none", "creating", "created", "given_up"] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];
export type MailboxStatus = (typeof MAILBOX_STATUSES)[number];
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];
export type ReviewReason = (typeof REVIEW_REASONS)[number];

/** The org set by `withOrg`; null outside it, so no row matches and no insert passes. */
export const currentOrgId = sql`nullif(current_setting('app.org_id', true), '')::uuid`;

/** The person set by `withUser`; null for the worker and for admin tasks, which see the whole org. */
export const currentUserId = sql`nullif(current_setting('app.user_id', true), '')::uuid`;

export const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const id = () => uuid("id").primaryKey().defaultRandom();
/** Filled from the current org, so repositories never pass it. */
export const orgId = () =>
  uuid("org_id")
    .notNull()
    .default(currentOrgId)
    .references(() => orgs.id);
export const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
export const createdAt = () => timestamptz("created_at").notNull().defaultNow();
const updatedAt = () => timestamptz("updated_at").notNull().defaultNow();

export const currentOrgPolicy = (name: string, column: AnyPgColumn) =>
  pgPolicy(name, { using: sql`${column} = ${currentOrgId}`, withCheck: sql`${column} = ${currentOrgId}` });

/** For rows that belong to a mailbox: the policy of `mailboxes` decides which ones a person can see. */
export const mailboxPolicy = (name: string, t: { orgId: AnyPgColumn; mailboxId: AnyPgColumn }) => {
  const rule = sql`${t.orgId} = ${currentOrgId} and (${currentUserId} is null or ${t.mailboxId} in (select id from mailboxes))`;
  return pgPolicy(name, { using: rule, withCheck: rule });
};

/** People see their own mailbox and those shared with them. Admins are no exception. */
const canSeeMailbox = (t: { id: AnyPgColumn; orgId: AnyPgColumn; ownerId: AnyPgColumn }) => sql`${t.orgId} = ${currentOrgId} and (
  ${currentUserId} is null or ${t.ownerId} = ${currentUserId}
  or exists (select 1 from mailbox_grants g where g.mailbox_id = ${t.id} and g.user_id = ${currentUserId}))`;

export const ROLES = ["owner", "admin", "member"] as const;
export type Role = (typeof ROLES)[number];

export const orgs = pgTable(
  "orgs",
  {
    id: id(),
    name: text("name").notNull(),
    wrappedDataKey: text("wrapped_data_key").notNull(),
    /** Parsed with `OrgSettingsSchema`, which fills in what is missing. */
    settings: jsonb("settings").notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    pgPolicy("orgs_current_org", { using: sql`${t.id} = ${currentOrgId}`, withCheck: sql`${t.id} = ${currentOrgId}` }),
  ],
);

/** Somebody who may sign in. Rows are made by invitation; the first sign-in fills in `googleSub`. */
export const users = pgTable(
  "users",
  {
    id: id(),
    orgId: orgId(),
    /** Unique across orgs, so that a sign-in leads to exactly one of them. */
    email: text("email").notNull().unique("users_email_unique"),
    /** Google's lasting ID of the account. The address alone could pass to somebody else. */
    googleSub: text("google_sub").unique("users_google_sub_unique"),
    role: text("role", { enum: ROLES }).notNull().default("member"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("users_org_id_id_unique").on(t.orgId, t.id),
    check("users_role_check", sql`${t.role} in (${inList(ROLES)})`),
    currentOrgPolicy("users_current_org", t.orgId),
  ],
);

export const mailboxes = pgTable(
  "mailboxes",
  {
    id: id(),
    orgId: orgId(),
    provider: text("provider", { enum: ["gmail"] }).notNull().default("gmail"),
    email: text("email").notNull(),
    /** Null until the person with this address signs in, for a mailbox connected on the command line. */
    ownerId: uuid("owner_id"),
    sealedRefreshToken: text("sealed_refresh_token").notNull(),
    // bigint mode: history ids can exceed 2^53.
    historyId: bigint("history_id", { mode: "bigint" }).notNull(),
    status: text("status", { enum: MAILBOX_STATUSES }).notNull().default("active"),
    /** Counts connects, so work started under an older token cannot change the state of a newer one. */
    connectionVersion: integer("connection_version").notNull().default(1),
    /** The owner granted more than reading: labels, drafts and inserting the digest. */
    canModify: boolean("can_modify").notNull().default(false),
    /** Parsed with `MailboxSettingsSchema`, which fills in what is missing. */
    settings: jsonb("settings").notNull().default({}),
    backfilledAt: timestamptz("backfilled_at"),
    lastSyncedAt: timestamptz("last_synced_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("mailboxes_org_id_email_unique").on(t.orgId, t.email),
    // Target of the composite foreign keys below.
    unique("mailboxes_org_id_id_unique").on(t.orgId, t.id),
    check("mailboxes_provider_check", sql`${t.provider} = 'gmail'`),
    check("mailboxes_status_check", sql`${t.status} in (${inList(MAILBOX_STATUSES)})`),
    foreignKey({
      name: "mailboxes_owner_fk",
      columns: [t.orgId, t.ownerId],
      foreignColumns: [users.orgId, users.id],
    }),
    pgPolicy("mailboxes_current_org", { using: canSeeMailbox(t), withCheck: canSeeMailbox(t) }),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: id(),
    orgId: orgId(),
    mailboxId: uuid("mailbox_id").notNull(),
    providerMessageId: text("provider_message_id").notNull(),
    providerThreadId: text("provider_thread_id"),
    status: text("status", { enum: MESSAGE_STATUSES }).notNull(),
    reviewReason: text("review_reason", { enum: REVIEW_REASONS }),
    from: jsonb("from").$type<SanitizedAddress>(),
    to: jsonb("to").$type<SanitizedAddress[]>(),
    cc: jsonb("cc").$type<SanitizedAddress[]>(),
    subject: text("subject").$type<SanitizedText>(),
    text: text("text").$type<SanitizedText>(),
    labels: text("labels").array(),
    receivedAt: timestamptz("received_at"),
    contentHash: text("content_hash"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("messages_mailbox_id_provider_message_id_unique").on(t.mailboxId, t.providerMessageId),
    // Target of the composite foreign keys below.
    unique("messages_org_id_id_unique").on(t.orgId, t.id),
    index("messages_thread_index").on(t.mailboxId, t.providerThreadId, t.receivedAt),
    index("messages_received_index").on(t.mailboxId, t.receivedAt),
    // Foreign key checks bypass row security, so org_id is part of the key: a row can only
    // point at a mailbox of its own org.
    foreignKey({
      name: "messages_mailbox_fk",
      columns: [t.orgId, t.mailboxId],
      foreignColumns: [mailboxes.orgId, mailboxes.id],
    }),
    check("messages_status_check", sql`${t.status} in (${inList(MESSAGE_STATUSES)})`),
    check("messages_review_reason_check", sql`${t.reviewReason} in (${inList(REVIEW_REASONS)})`),
    check(
      "messages_needs_review_has_reason_check",
      sql`(${t.status} = 'needs_review') = (${t.reviewReason} is not null)`,
    ),
    check(
      "messages_needs_review_has_no_content_check",
      sql`${t.status} <> 'needs_review' or num_nonnulls(${t.subject}, ${t.text}, ${t.from}, ${t.to}, ${t.cc}) = 0`,
    ),
    mailboxPolicy("messages_current_org", t),
  ],
);

/** Messages found in a mailbox but not stored yet. Only ids, so nothing here needs sealing. */
export const pendingMessages = pgTable(
  "pending_messages",
  {
    orgId: orgId(),
    mailboxId: uuid("mailbox_id").notNull(),
    providerMessageId: text("provider_message_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.mailboxId, t.providerMessageId] }),
    foreignKey({
      name: "pending_messages_mailbox_fk",
      columns: [t.orgId, t.mailboxId],
      foreignColumns: [mailboxes.orgId, mailboxes.id],
    }),
    mailboxPolicy("pending_messages_current_org", t),
  ],
);

export const piiVault = pgTable(
  "pii_vault",
  {
    id: id(),
    orgId: orgId(),
    mailboxId: uuid("mailbox_id").notNull(),
    providerThreadId: text("provider_thread_id").notNull(),
    sealedTokens: text("sealed_tokens").notNull(),
    lastActivityAt: timestamptz("last_activity_at").notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("pii_vault_mailbox_id_provider_thread_id_unique").on(t.mailboxId, t.providerThreadId),
    foreignKey({
      name: "pii_vault_mailbox_fk",
      columns: [t.orgId, t.mailboxId],
      foreignColumns: [mailboxes.orgId, mailboxes.id],
    }),
    mailboxPolicy("pii_vault_current_org", t),
  ],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: id(),
    orgId: orgId(),
    action: text("action").notNull(),
    subjectId: uuid("subject_id").notNull(),
    /** Who did it; null for the command line. Not a foreign key: the record outlives the person's account. */
    actorId: uuid("actor_id"),
    createdAt: createdAt(),
  },
  (t) => [
    index("audit_log_created_index").on(t.orgId, t.createdAt),
    pgPolicy("audit_log_current_org", {
      using: sql`${t.orgId} = ${currentOrgId}`,
      withCheck: sql`${t.orgId} = ${currentOrgId}`,
    }),
  ],
);

/**
 * What a model said about one stored message. `sorted`: a local model read a message that could not be sanitized,
 * and only its choices are kept. `needs_review`: no model gave a usable answer.
 */
export const insights = pgTable(
  "insights",
  {
    messageId: uuid("message_id").primaryKey(),
    orgId: orgId(),
    mailboxId: uuid("mailbox_id").notNull(),
    status: text("status", { enum: INSIGHT_STATUSES }).notNull(),
    category: text("category").$type<Category>(),
    priority: smallint("priority").$type<Priority>(),
    summary: text("summary").$type<SanitizedText>(),
    actionItems: jsonb("action_items").$type<SanitizedText[]>(),
    deadlines: jsonb("deadlines").$type<EmailInsight["deadlines"]>(),
    needsReply: boolean("needs_reply"),
    confidence: real("confidence"),
    model: text("model").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("insights_mailbox_index").on(t.mailboxId, t.createdAt),
    foreignKey({
      name: "insights_message_fk",
      columns: [t.orgId, t.messageId],
      foreignColumns: [messages.orgId, messages.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "insights_mailbox_fk",
      columns: [t.orgId, t.mailboxId],
      foreignColumns: [mailboxes.orgId, mailboxes.id],
    }),
    check("insights_status_check", sql`${t.status} in (${inList(INSIGHT_STATUSES)})`),
    check("insights_priority_check", sql`${t.priority} between 1 and 4`),
    check(
      "insights_ok_is_complete_check",
      sql`${t.status} <> 'ok' or num_nulls(${t.category}, ${t.priority}, ${t.summary}, ${t.actionItems}, ${t.deadlines}, ${t.needsReply}, ${t.confidence}) = 0`,
    ),
    check(
      "insights_sorted_has_no_text_check",
      sql`${t.status} <> 'sorted' or (num_nonnulls(${t.summary}, ${t.actionItems}, ${t.deadlines}) = 0 and num_nulls(${t.category}, ${t.priority}, ${t.needsReply}, ${t.confidence}) = 0)`,
    ),
    mailboxPolicy("insights_current_org", t),
  ],
);

/** One row per task given to a model. Numbers and codes only, never prompts or answers. */
export const modelRuns = pgTable(
  "model_runs",
  {
    id: id(),
    orgId: orgId(),
    mailboxId: uuid("mailbox_id").notNull(),
    /** Null for a task about more than one message. */
    messageId: uuid("message_id"),
    task: text("task", { enum: MODEL_TASKS }).notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull(),
    outputTokens: integer("output_tokens").notNull(),
    /** Null when no price is configured for the model. */
    costUsd: doublePrecision("cost_usd"),
    latencyMs: integer("latency_ms").notNull(),
    outcome: text("outcome", { enum: MODEL_OUTCOMES }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("model_runs_message_index").on(t.messageId, t.task),
    index("model_runs_created_index").on(t.orgId, t.createdAt),
    foreignKey({
      name: "model_runs_mailbox_fk",
      columns: [t.orgId, t.mailboxId],
      foreignColumns: [mailboxes.orgId, mailboxes.id],
    }),
    foreignKey({
      name: "model_runs_message_fk",
      columns: [t.orgId, t.messageId],
      foreignColumns: [messages.orgId, messages.id],
    }).onDelete("cascade"),
    check("model_runs_task_check", sql`${t.task} in (${inList(MODEL_TASKS)})`),
    check("model_runs_outcome_check", sql`${t.outcome} in (${inList(MODEL_OUTCOMES)})`),
    mailboxPolicy("model_runs_current_org", t),
  ],
);

/** What was done in Gmail about one message. A row with `finishedAt` means there is nothing left to do. */
export const messageActions = pgTable(
  "message_actions",
  {
    messageId: uuid("message_id").primaryKey(),
    orgId: orgId(),
    mailboxId: uuid("mailbox_id").notNull(),
    /** `creating` is saved before Gmail is asked, so that a crash cannot lead to a second draft. */
    draftStatus: text("draft_status", { enum: DRAFT_STATUSES }).notNull().default("none"),
    draftId: text("draft_id"),
    finishedAt: timestamptz("finished_at"),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: "message_actions_message_fk",
      columns: [t.orgId, t.messageId],
      foreignColumns: [messages.orgId, messages.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "message_actions_mailbox_fk",
      columns: [t.orgId, t.mailboxId],
      foreignColumns: [mailboxes.orgId, mailboxes.id],
    }),
    check("message_actions_draft_status_check", sql`${t.draftStatus} in (${inList(DRAFT_STATUSES)})`),
    mailboxPolicy("message_actions_current_org", t),
  ],
);

export type DigestItem = {
  messageId: string;
  priority: Priority;
  category: string;
  summary: SanitizedText;
  needsReply: boolean;
};

/** One morning overview. Its texts use tokens of their own, because it covers many threads. */
export const digests = pgTable(
  "digests",
  {
    id: id(),
    orgId: orgId(),
    mailboxId: uuid("mailbox_id").notNull(),
    /** The owner's local date. */
    day: date("day", { mode: "string" }).notNull(),
    overview: text("overview").$type<SanitizedText>(),
    items: jsonb("items").$type<DigestItem[]>().notNull(),
    sealedTokens: text("sealed_tokens"),
    /** The end of the time covered; the next digest starts here. */
    coveredUntil: timestamptz("covered_until").notNull(),
    /** Null while it is not in the owner's inbox. */
    providerMessageId: text("provider_message_id"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("digests_mailbox_id_day_unique").on(t.mailboxId, t.day),
    foreignKey({
      name: "digests_mailbox_fk",
      columns: [t.orgId, t.mailboxId],
      foreignColumns: [mailboxes.orgId, mailboxes.id],
    }),
    mailboxPolicy("digests_current_org", t),
  ],
);
