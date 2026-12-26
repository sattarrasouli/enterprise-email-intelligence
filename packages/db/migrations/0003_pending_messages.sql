CREATE TABLE "pending_messages" (
	"org_id" uuid DEFAULT nullif(current_setting('app.org_id', true), '')::uuid NOT NULL,
	"mailbox_id" uuid NOT NULL,
	"provider_message_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pending_messages_mailbox_id_provider_message_id_pk" PRIMARY KEY("mailbox_id","provider_message_id")
);
--> statement-breakpoint
ALTER TABLE "pending_messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "pending_messages" ADD CONSTRAINT "pending_messages_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_messages" ADD CONSTRAINT "pending_messages_mailbox_fk" FOREIGN KEY ("org_id","mailbox_id") REFERENCES "public"."mailboxes"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "pending_messages_current_org" ON "pending_messages" AS PERMISSIVE FOR ALL TO public USING ("pending_messages"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("pending_messages"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- The grant in 0001 covers only the tables that existed then.
GRANT SELECT, INSERT, UPDATE, DELETE ON "pending_messages" TO eei_app;
