ALTER TYPE "public"."key_provider" ADD VALUE 'openai';--> statement-breakpoint
ALTER TYPE "public"."key_provider" ADD VALUE 'gemini';--> statement-breakpoint
ALTER TYPE "public"."key_provider" ADD VALUE 'glm';--> statement-breakpoint
ALTER TYPE "public"."key_provider" ADD VALUE 'deepseek';--> statement-breakpoint
ALTER TYPE "public"."key_provider" ADD VALUE 'mistral';--> statement-breakpoint
ALTER TYPE "public"."key_provider" ADD VALUE 'groq';--> statement-breakpoint
ALTER TYPE "public"."key_provider" ADD VALUE 'xai';--> statement-breakpoint
ALTER TYPE "public"."key_provider" ADD VALUE 'openrouter';--> statement-breakpoint
ALTER TYPE "public"."key_provider" ADD VALUE 'qwen';--> statement-breakpoint
ALTER TYPE "public"."key_provider" ADD VALUE 'moonshot';--> statement-breakpoint
ALTER TYPE "public"."key_provider" ADD VALUE 'custom';--> statement-breakpoint
ALTER TABLE "user_api_keys" ADD COLUMN "model" text;--> statement-breakpoint
ALTER TABLE "user_api_keys" ADD COLUMN "models" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "user_api_keys" ADD COLUMN "base_url" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "ai_provider" "key_provider";