CREATE TABLE "events" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"invitation_id" text,
	"type" text NOT NULL,
	"detail" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "invitations" (
	"run_id" text NOT NULL,
	"id" text NOT NULL,
	"position" integer NOT NULL,
	"creator_id" text NOT NULL,
	"creator_name" text NOT NULL,
	"creator_email" text NOT NULL,
	"niche" text NOT NULL,
	"campaign" text NOT NULL,
	"product" text NOT NULL,
	"deliverables" text NOT NULL,
	"posting_deadline" text NOT NULL,
	"manager_email" text NOT NULL,
	"standard_fee" integer NOT NULL,
	"max_fee" integer NOT NULL,
	"state" text NOT NULL,
	"agreed_fee" integer,
	"offered_fee" integer NOT NULL,
	"last_stated_fee" integer,
	"counter_used" boolean DEFAULT false NOT NULL,
	"clarify_used" boolean DEFAULT false NOT NULL,
	"reminder_sent" boolean DEFAULT false NOT NULL,
	"do_not_contact" boolean DEFAULT false NOT NULL,
	"escalation_sent" boolean DEFAULT false NOT NULL,
	"closing_sent" boolean DEFAULT false NOT NULL,
	"has_replied" boolean DEFAULT false NOT NULL,
	"invite_sent" boolean DEFAULT false NOT NULL,
	"gmail_thread_id" text,
	"escalation_reason" text,
	"last_outbound_at" timestamp with time zone,
	CONSTRAINT "invitations_run_id_id_pk" PRIMARY KEY("run_id","id")
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"invitation_id" text NOT NULL,
	"direction" text NOT NULL,
	"provider_message_id" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"classifier_json" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	"processed_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	CONSTRAINT "messages_provider_message_id_unique" UNIQUE("provider_message_id")
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"deadline_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"summary_sent_at" timestamp with time zone,
	"source_file_name" text
);
--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "events_run_idx" ON "events" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "invitations_run_idx" ON "invitations" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "messages_inv_idx" ON "messages" USING btree ("run_id","invitation_id");