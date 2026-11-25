CREATE TYPE "public"."circuit_state" AS ENUM('closed', 'open', 'half_open');--> statement-breakpoint
CREATE TABLE "destination_circuits" (
	"destination_id" uuid PRIMARY KEY NOT NULL,
	"state" "circuit_state" DEFAULT 'closed' NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"last_failure_at" timestamp with time zone,
	"opened_at" timestamp with time zone,
	"cooldown_ms" integer,
	"next_probe_at" timestamp with time zone,
	"probe_delivery_id" uuid,
	"probe_attempt_number" integer,
	"probe_expires_at" timestamp with time zone,
	"paused_at" timestamp with time zone,
	CONSTRAINT "destination_circuits_open_has_probe_time" CHECK ("destination_circuits"."state" <> 'open' OR ("destination_circuits"."next_probe_at" IS NOT NULL AND "destination_circuits"."cooldown_ms" IS NOT NULL)),
	CONSTRAINT "destination_circuits_half_open_has_probe" CHECK ("destination_circuits"."state" <> 'half_open' OR ("destination_circuits"."probe_delivery_id" IS NOT NULL AND "destination_circuits"."probe_attempt_number" IS NOT NULL AND "destination_circuits"."probe_expires_at" IS NOT NULL AND "destination_circuits"."cooldown_ms" IS NOT NULL)),
	CONSTRAINT "destination_circuits_failures_not_negative" CHECK ("destination_circuits"."consecutive_failures" >= 0)
);
--> statement-breakpoint
DROP INDEX "deliveries_due_index";--> statement-breakpoint
ALTER TABLE "delivery_attempts" ADD COLUMN "is_probe" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "destination_circuits" ADD CONSTRAINT "destination_circuits_destination_id_destinations_id_fk" FOREIGN KEY ("destination_id") REFERENCES "public"."destinations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deliveries_pending_destination_due_index" ON "deliveries" USING btree ("destination_id","next_attempt_at") WHERE "deliveries"."status" = 'pending';