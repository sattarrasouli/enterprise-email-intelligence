CREATE TABLE "pilot_labels" (
	"message_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid DEFAULT nullif(current_setting('app.org_id', true), '')::uuid NOT NULL,
	"mailbox_id" uuid NOT NULL,
	"category" text NOT NULL,
	"priority" smallint NOT NULL,
	"needs_reply" boolean NOT NULL,
	"hidden_direct" integer NOT NULL,
	"hidden_other" integer NOT NULL,
	"missed_direct" integer NOT NULL,
	"missed_other" integer NOT NULL,
	"hidden_wrongly" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pilot_labels_counts_check" CHECK (least("pilot_labels"."missed_direct", "pilot_labels"."missed_other", "pilot_labels"."hidden_wrongly") >= 0 and "pilot_labels"."hidden_wrongly" <= "pilot_labels"."hidden_direct" + "pilot_labels"."hidden_other")
);
--> statement-breakpoint
ALTER TABLE "pilot_labels" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "pilot_labels" ADD CONSTRAINT "pilot_labels_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pilot_labels" ADD CONSTRAINT "pilot_labels_message_fk" FOREIGN KEY ("org_id","message_id") REFERENCES "public"."messages"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "pilot_labels_current_org" ON "pilot_labels" AS PERMISSIVE FOR ALL TO public USING ("pilot_labels"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (nullif(current_setting('app.user_id', true), '')::uuid is null or "pilot_labels"."mailbox_id" in (select id from mailboxes))) WITH CHECK ("pilot_labels"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid and (nullif(current_setting('app.user_id', true), '')::uuid is null or "pilot_labels"."mailbox_id" in (select id from mailboxes)));--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "pilot_labels" TO eei_app;
