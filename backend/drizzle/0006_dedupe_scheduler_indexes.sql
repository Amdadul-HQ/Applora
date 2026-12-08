ALTER TABLE "facebook_pages" ADD COLUMN "last_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_roles" ADD COLUMN "full_searched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "fingerprint" text;--> statement-breakpoint
CREATE INDEX "applications_job_idx" ON "applications" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "applications_resume_idx" ON "applications" USING btree ("resume_id");--> statement-breakpoint
CREATE INDEX "applications_mailbox_idx" ON "applications" USING btree ("mail_account_id");--> statement-breakpoint
CREATE INDEX "applications_rule_idx" ON "applications" USING btree ("rule_id");--> statement-breakpoint
CREATE INDEX "auto_apply_role_idx" ON "auto_apply_rules" USING btree ("role_id");--> statement-breakpoint
CREATE INDEX "company_research_job_idx" ON "company_research" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "facebook_pages_due_idx" ON "facebook_pages" USING btree ("active","last_attempt_at");--> statement-breakpoint
CREATE INDEX "job_roles_due_idx" ON "job_roles" USING btree ("active","last_searched_at");--> statement-breakpoint
CREATE INDEX "jobs_fingerprint_idx" ON "jobs" USING btree ("fingerprint");--> statement-breakpoint
CREATE INDEX "resume_roles_role_idx" ON "resume_roles" USING btree ("role_id");--> statement-breakpoint
CREATE INDEX "source_posts_job_idx" ON "source_posts" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "user_jobs_job_idx" ON "user_jobs" USING btree ("job_id");--> statement-breakpoint
UPDATE "job_roles" SET "full_searched_at" = "last_searched_at";--> statement-breakpoint
UPDATE "facebook_pages" SET "last_attempt_at" = "last_fetched_at";
