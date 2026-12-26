CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid DEFAULT nullif(current_setting('app.org_id', true), '')::uuid NOT NULL,
	"action" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audit_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "mailboxes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid DEFAULT nullif(current_setting('app.org_id', true), '')::uuid NOT NULL,
	"provider" text DEFAULT 'gmail' NOT NULL,
	"email" text NOT NULL,
	"sealed_refresh_token" text NOT NULL,
	"history_id" bigint NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"backfilled_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mailboxes_org_id_email_unique" UNIQUE("org_id","email"),
	CONSTRAINT "mailboxes_org_id_id_unique" UNIQUE("org_id","id"),
	CONSTRAINT "mailboxes_provider_check" CHECK ("mailboxes"."provider" = 'gmail'),
	CONSTRAINT "mailboxes_status_check" CHECK ("mailboxes"."status" in ('active', 'needs_reauth'))
);
--> statement-breakpoint
ALTER TABLE "mailboxes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid DEFAULT nullif(current_setting('app.org_id', true), '')::uuid NOT NULL,
	"mailbox_id" uuid NOT NULL,
	"provider_message_id" text NOT NULL,
	"provider_thread_id" text,
	"status" text NOT NULL,
	"review_reason" text,
	"from" jsonb,
	"to" jsonb,
	"cc" jsonb,
	"subject" text,
	"text" text,
	"labels" text[],
	"received_at" timestamp with time zone,
	"content_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "messages_mailbox_id_provider_message_id_unique" UNIQUE("mailbox_id","provider_message_id"),
	CONSTRAINT "messages_status_check" CHECK ("messages"."status" in ('sanitized', 'needs_review')),
	CONSTRAINT "messages_review_reason_check" CHECK ("messages"."review_reason" in ('invalid_input', 'detector_failed', 'detector_timeout', 'tripwire', 'fetch_failed', 'parse_failed', 'internal')),
	CONSTRAINT "messages_needs_review_has_reason_check" CHECK (("messages"."status" = 'needs_review') = ("messages"."review_reason" is not null)),
	CONSTRAINT "messages_needs_review_has_no_content_check" CHECK ("messages"."status" <> 'needs_review' or num_nonnulls("messages"."subject", "messages"."text", "messages"."from", "messages"."to", "messages"."cc") = 0)
);
--> statement-breakpoint
ALTER TABLE "messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "orgs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"wrapped_data_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "orgs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pii_vault" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid DEFAULT nullif(current_setting('app.org_id', true), '')::uuid NOT NULL,
	"mailbox_id" uuid NOT NULL,
	"provider_thread_id" text NOT NULL,
	"sealed_tokens" text NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pii_vault_mailbox_id_provider_thread_id_unique" UNIQUE("mailbox_id","provider_thread_id")
);
--> statement-breakpoint
ALTER TABLE "pii_vault" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailboxes" ADD CONSTRAINT "mailboxes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_mailbox_fk" FOREIGN KEY ("org_id","mailbox_id") REFERENCES "public"."mailboxes"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pii_vault" ADD CONSTRAINT "pii_vault_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pii_vault" ADD CONSTRAINT "pii_vault_mailbox_fk" FOREIGN KEY ("org_id","mailbox_id") REFERENCES "public"."mailboxes"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "audit_log_current_org" ON "audit_log" AS PERMISSIVE FOR ALL TO public USING ("audit_log"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("audit_log"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "mailboxes_current_org" ON "mailboxes" AS PERMISSIVE FOR ALL TO public USING ("mailboxes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("mailboxes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "messages_current_org" ON "messages" AS PERMISSIVE FOR ALL TO public USING ("messages"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("messages"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "orgs_current_org" ON "orgs" AS PERMISSIVE FOR ALL TO public USING ("orgs"."id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("orgs"."id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "pii_vault_current_org" ON "pii_vault" AS PERMISSIVE FOR ALL TO public USING ("pii_vault"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("pii_vault"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);