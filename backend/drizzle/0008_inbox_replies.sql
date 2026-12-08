CREATE TYPE "public"."reply_kind" AS ENUM('reply', 'auto_reply', 'bounce');--> statement-breakpoint
ALTER TYPE "public"."application_event" ADD VALUE 'reply';--> statement-breakpoint
CREATE TABLE "mail_replies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"mail_account_id" uuid,
	"message_id" text NOT NULL,
	"kind" "reply_kind" DEFAULT 'reply' NOT NULL,
	"from_email" text NOT NULL,
	"from_name" text,
	"subject" text DEFAULT '' NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mail_accounts" ADD COLUMN "inbox_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mail_accounts" ADD COLUMN "inbox_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mail_accounts" ADD COLUMN "inbox_error" text;--> statement-breakpoint
ALTER TABLE "mail_accounts" ADD COLUMN "inbox_uid_validity" text;--> statement-breakpoint
ALTER TABLE "mail_accounts" ADD COLUMN "inbox_last_uid" integer;--> statement-breakpoint
ALTER TABLE "mail_replies" ADD CONSTRAINT "mail_replies_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_replies" ADD CONSTRAINT "mail_replies_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail_replies" ADD CONSTRAINT "mail_replies_mail_account_id_mail_accounts_id_fk" FOREIGN KEY ("mail_account_id") REFERENCES "public"."mail_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mail_replies_app_message_idx" ON "mail_replies" USING btree ("application_id","message_id");--> statement-breakpoint
CREATE INDEX "mail_replies_user_received_idx" ON "mail_replies" USING btree ("user_id","received_at");--> statement-breakpoint
CREATE INDEX "mail_replies_mailbox_idx" ON "mail_replies" USING btree ("mail_account_id");--> statement-breakpoint
CREATE INDEX "mail_accounts_inbox_idx" ON "mail_accounts" USING btree ("inbox_enabled","inbox_checked_at");