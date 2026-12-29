ALTER TABLE "messages" ADD CONSTRAINT "messages_org_id_id_unique" UNIQUE("org_id","id");--> statement-breakpoint
CREATE TABLE "insights" (
	"message_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid DEFAULT nullif(current_setting('app.org_id', true), '')::uuid NOT NULL,
	"mailbox_id" uuid NOT NULL,
	"status" text NOT NULL,
	"category" text,
	"priority" smallint,
	"summary" text,
	"action_items" jsonb,
	"deadlines" jsonb,
	"needs_reply" boolean,
	"confidence" real,
	"model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "insights_status_check" CHECK ("insights"."status" in ('ok', 'needs_review')),
	CONSTRAINT "insights_priority_check" CHECK ("insights"."priority" between 1 and 4),
	CONSTRAINT "insights_ok_is_complete_check" CHECK ("insights"."status" <> 'ok' or num_nulls("insights"."category", "insights"."priority", "insights"."summary", "insights"."action_items", "insights"."deadlines", "insights"."needs_reply", "insights"."confidence") = 0)
);
--> statement-breakpoint
ALTER TABLE "insights" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "model_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid DEFAULT nullif(current_setting('app.org_id', true), '')::uuid NOT NULL,
	"mailbox_id" uuid NOT NULL,
	"message_id" uuid,
	"task" text NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer NOT NULL,
	"output_tokens" integer NOT NULL,
	"cost_usd" double precision,
	"latency_ms" integer NOT NULL,
	"outcome" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_runs_task_check" CHECK ("model_runs"."task" in ('analyze', 'draft', 'digest')),
	CONSTRAINT "model_runs_outcome_check" CHECK ("model_runs"."outcome" in ('ok', 'invalid_output', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "model_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "insights" ADD CONSTRAINT "insights_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insights" ADD CONSTRAINT "insights_message_fk" FOREIGN KEY ("org_id","message_id") REFERENCES "public"."messages"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insights" ADD CONSTRAINT "insights_mailbox_fk" FOREIGN KEY ("org_id","mailbox_id") REFERENCES "public"."mailboxes"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_runs" ADD CONSTRAINT "model_runs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_runs" ADD CONSTRAINT "model_runs_mailbox_fk" FOREIGN KEY ("org_id","mailbox_id") REFERENCES "public"."mailboxes"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_runs" ADD CONSTRAINT "model_runs_message_fk" FOREIGN KEY ("org_id","message_id") REFERENCES "public"."messages"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "insights_mailbox_index" ON "insights" USING btree ("mailbox_id","created_at");--> statement-breakpoint
CREATE INDEX "model_runs_message_index" ON "model_runs" USING btree ("message_id","task");--> statement-breakpoint
CREATE INDEX "model_runs_created_index" ON "model_runs" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "messages_thread_index" ON "messages" USING btree ("mailbox_id","provider_thread_id","received_at");--> statement-breakpoint
CREATE INDEX "messages_received_index" ON "messages" USING btree ("mailbox_id","received_at");--> statement-breakpoint
CREATE POLICY "insights_current_org" ON "insights" AS PERMISSIVE FOR ALL TO public USING ("insights"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("insights"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "model_runs_current_org" ON "model_runs" AS PERMISSIVE FOR ALL TO public USING ("model_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK ("model_runs"."org_id" = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "insights", "model_runs" TO eei_app;
