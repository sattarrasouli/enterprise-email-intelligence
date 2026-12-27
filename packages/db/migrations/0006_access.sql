CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid DEFAULT nullif(current_setting('app.org_id', true), '')::uuid NOT NULL,
	"email" text NOT NULL,
	"google_sub" text,
	"role" text DEFAULT 'member' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email"),
	CONSTRAINT "users_google_sub_unique" UNIQUE("google_sub"),
	CONSTRAINT "users_org_id_id_unique" UNIQUE("org_id","id"),
	CONSTRAINT "users_role_check" CHECK ("users"."role" in ('owner', 'admin', 'member'))
);
--> statement-breakpoint
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "mailbox_grants" (
	"org_id" uuid DEFAULT nullif(current_setting('app.org_id', true), '')::uuid NOT NULL,
	"mailbox_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mailbox_grants_mailbox_id_user_id_pk" PRIMARY KEY("mailbox_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "mailbox_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid DEFAULT nullif(current_setting('app.org_id', true), '')::uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "actor_id" uuid;--> statement-breakpoint
ALTER TABLE "mailboxes" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox_grants" ADD CONSTRAINT "mailbox_grants_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox_grants" ADD CONSTRAINT "mailbox_grants_mailbox_fk" FOREIGN KEY ("org_id","mailbox_id") REFERENCES "public"."mailboxes"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox_grants" ADD CONSTRAINT "mailbox_grants_user_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "public"."users"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_fk" FOREIGN KEY ("org_id","user_id") REFERENCES "public"."users"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sessions_expires_index" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "mailboxes" ADD CONSTRAINT "mailboxes_owner_fk" FOREIGN KEY ("org_id","owner_id") REFERENCES "public"."users"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_created_index" ON "audit_log" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE POLICY "users_current_org" ON "users" AS PERMISSIVE FOR ALL TO public USING ("users"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("users"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "mailbox_grants_current_org" ON "mailbox_grants" AS PERMISSIVE FOR ALL TO public USING ("mailbox_grants"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("mailbox_grants"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "sessions_current_org" ON "sessions" AS PERMISSIVE FOR ALL TO public USING ("sessions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("sessions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
ALTER POLICY "digests_current_org" ON "digests" TO public USING ("digests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (nullif(current_setting('app.user_id', true), '')::uuid is null or "digests"."mailbox_id" in (select id from mailboxes))) WITH CHECK ("digests"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (nullif(current_setting('app.user_id', true), '')::uuid is null or "digests"."mailbox_id" in (select id from mailboxes)));--> statement-breakpoint
ALTER POLICY "insights_current_org" ON "insights" TO public USING ("insights"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (nullif(current_setting('app.user_id', true), '')::uuid is null or "insights"."mailbox_id" in (select id from mailboxes))) WITH CHECK ("insights"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (nullif(current_setting('app.user_id', true), '')::uuid is null or "insights"."mailbox_id" in (select id from mailboxes)));--> statement-breakpoint
ALTER POLICY "mailboxes_current_org" ON "mailboxes" TO public USING ("mailboxes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (
  nullif(current_setting('app.user_id', true), '')::uuid is null or "mailboxes"."owner_id" = nullif(current_setting('app.user_id', true), '')::uuid
  or exists (select 1 from mailbox_grants g where g.mailbox_id = "mailboxes"."id" and g.user_id = nullif(current_setting('app.user_id', true), '')::uuid))) WITH CHECK ("mailboxes"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (
  nullif(current_setting('app.user_id', true), '')::uuid is null or "mailboxes"."owner_id" = nullif(current_setting('app.user_id', true), '')::uuid
  or exists (select 1 from mailbox_grants g where g.mailbox_id = "mailboxes"."id" and g.user_id = nullif(current_setting('app.user_id', true), '')::uuid)));--> statement-breakpoint
ALTER POLICY "message_actions_current_org" ON "message_actions" TO public USING ("message_actions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (nullif(current_setting('app.user_id', true), '')::uuid is null or "message_actions"."mailbox_id" in (select id from mailboxes))) WITH CHECK ("message_actions"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (nullif(current_setting('app.user_id', true), '')::uuid is null or "message_actions"."mailbox_id" in (select id from mailboxes)));--> statement-breakpoint
ALTER POLICY "messages_current_org" ON "messages" TO public USING ("messages"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (nullif(current_setting('app.user_id', true), '')::uuid is null or "messages"."mailbox_id" in (select id from mailboxes))) WITH CHECK ("messages"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (nullif(current_setting('app.user_id', true), '')::uuid is null or "messages"."mailbox_id" in (select id from mailboxes)));--> statement-breakpoint
ALTER POLICY "model_runs_current_org" ON "model_runs" TO public USING ("model_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (nullif(current_setting('app.user_id', true), '')::uuid is null or "model_runs"."mailbox_id" in (select id from mailboxes))) WITH CHECK ("model_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (nullif(current_setting('app.user_id', true), '')::uuid is null or "model_runs"."mailbox_id" in (select id from mailboxes)));--> statement-breakpoint
ALTER POLICY "pending_messages_current_org" ON "pending_messages" TO public USING ("pending_messages"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (nullif(current_setting('app.user_id', true), '')::uuid is null or "pending_messages"."mailbox_id" in (select id from mailboxes))) WITH CHECK ("pending_messages"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (nullif(current_setting('app.user_id', true), '')::uuid is null or "pending_messages"."mailbox_id" in (select id from mailboxes)));--> statement-breakpoint
ALTER POLICY "pii_vault_current_org" ON "pii_vault" TO public USING ("pii_vault"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (nullif(current_setting('app.user_id', true), '')::uuid is null or "pii_vault"."mailbox_id" in (select id from mailboxes))) WITH CHECK ("pii_vault"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (nullif(current_setting('app.user_id', true), '')::uuid is null or "pii_vault"."mailbox_id" in (select id from mailboxes)));--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "users", "sessions", "mailbox_grants" TO eei_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE ON "audit_log" FROM eei_app;
