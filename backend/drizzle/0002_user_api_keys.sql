CREATE TYPE "public"."key_provider" AS ENUM('anthropic', 'serpapi', 'jsearch', 'adzuna');--> statement-breakpoint
CREATE TYPE "public"."key_status" AS ENUM('ok', 'invalid');--> statement-breakpoint
CREATE TABLE "user_api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" "key_provider" NOT NULL,
	"secret" text NOT NULL,
	"hint" text NOT NULL,
	"status" "key_status" DEFAULT 'ok' NOT NULL,
	"last_error" text,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_api_keys" ADD CONSTRAINT "user_api_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_api_keys_user_provider_idx" ON "user_api_keys" USING btree ("user_id","provider");