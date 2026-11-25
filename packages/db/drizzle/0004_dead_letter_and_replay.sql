CREATE TYPE "public"."dead_reason" AS ENUM('attempts_exhausted', 'expired');--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "attempt_budget_base" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "replay_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "replayed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "dead_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "dead_reason" "dead_reason";--> statement-breakpoint
-- Added by hand: rows that are already dead need a time and a reason before the
-- constraints below can be created. The last finished attempt is the best record of
-- when one died.
UPDATE "deliveries" d SET
  "dead_at" = COALESCE(
    (SELECT max(a."finished_at") FROM "delivery_attempts" a WHERE a."delivery_id" = d."id"),
    d."created_at"
  ),
  "dead_reason" = 'attempts_exhausted'
WHERE d."status" = 'dead';--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_dead_at_matches_status" CHECK (("deliveries"."status" = 'dead') = ("deliveries"."dead_at" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_dead_reason_matches_dead_at" CHECK (("deliveries"."dead_reason" IS NULL) = ("deliveries"."dead_at" IS NULL));--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_attempt_budget_base_in_range" CHECK ("deliveries"."attempt_budget_base" >= 0 AND "deliveries"."attempt_budget_base" <= "deliveries"."attempt_count");--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_replay_count_not_negative" CHECK ("deliveries"."replay_count" >= 0);