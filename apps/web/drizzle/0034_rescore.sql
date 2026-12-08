-- KNT-212. A `reject` queues a `rescore` job, which scores the last review again. Only adds: an
-- enum value, a table and nullable columns. The release before runs on it, and its runners never
-- claim the new kind. No statement of this migration uses the new enum value: Postgres refuses it
-- in the transaction that adds it.
ALTER TYPE "public"."job_kind" ADD VALUE 'rescore';--> statement-breakpoint
CREATE TABLE "rescores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"review_id" uuid NOT NULL,
	"repo_id" uuid NOT NULL,
	"pr_number" integer NOT NULL,
	"head_sha" text NOT NULL,
	"model" text NOT NULL,
	"cost_usd" numeric(10, 6),
	"from_score" smallint NOT NULL,
	"score" smallint NOT NULL,
	"result" jsonb NOT NULL,
	"published_at" timestamp with time zone,
	"applied" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rescores_score_range" CHECK ("rescores"."from_score" between 1 and 5 and "rescores"."score" between 1 and 5)
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "review_id" uuid;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN "raw_score" smallint;--> statement-breakpoint
ALTER TABLE "reviews" ADD COLUMN "rescored_from" smallint;--> statement-breakpoint
ALTER TABLE "rescores" ADD CONSTRAINT "rescores_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rescores" ADD CONSTRAINT "rescores_review_id_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rescores" ADD CONSTRAINT "rescores_repo_id_repos_id_fk" FOREIGN KEY ("repo_id") REFERENCES "public"."repos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rescores_job_id_idx" ON "rescores" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "rescores_review_id_idx" ON "rescores" USING btree ("review_id");--> statement-breakpoint
CREATE INDEX "rescores_repo_pr_idx" ON "rescores" USING btree ("repo_id","pr_number");--> statement-breakpoint
CREATE INDEX "rescores_repo_created_at_idx" ON "rescores" USING btree ("repo_id","created_at");--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_review_id_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jobs_review_id_idx" ON "jobs" USING btree ("review_id") WHERE "jobs"."review_id" is not null;