CREATE TYPE "public"."post_channel" AS ENUM('facebook_page', 'facebook_email');--> statement-breakpoint
CREATE TYPE "public"."post_verdict" AS ENUM('added', 'not_hiring', 'no_match', 'expired', 'scam', 'duplicate', 'error');--> statement-breakpoint
ALTER TYPE "public"."job_source" ADD VALUE 'facebook';--> statement-breakpoint
CREATE TABLE "facebook_pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"page_ref" text NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"last_fetched_at" timestamp with time zone,
	"last_post_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "source_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"channel" "post_channel" NOT NULL,
	"external_id" text NOT NULL,
	"source_name" text,
	"text" text NOT NULL,
	"url" text,
	"posted_at" timestamp with time zone,
	"verdict" "post_verdict" NOT NULL,
	"reason" text,
	"title" text,
	"deadline" timestamp with time zone,
	"job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "deadline" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "inbound_token" text;--> statement-breakpoint
ALTER TABLE "facebook_pages" ADD CONSTRAINT "facebook_pages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_posts" ADD CONSTRAINT "source_posts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_posts" ADD CONSTRAINT "source_posts_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "facebook_pages_user_ref_idx" ON "facebook_pages" USING btree ("user_id","page_ref");--> statement-breakpoint
CREATE UNIQUE INDEX "source_posts_user_channel_ext_idx" ON "source_posts" USING btree ("user_id","channel","external_id");--> statement-breakpoint
CREATE INDEX "source_posts_user_created_idx" ON "source_posts" USING btree ("user_id","created_at");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_inbound_token_unique" UNIQUE("inbound_token");