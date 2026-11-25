CREATE TYPE "public"."attempt_outcome" AS ENUM('success', 'http_error', 'timeout', 'connection_error', 'tls_error', 'blocked_address', 'internal_error', 'aborted', 'abandoned');--> statement-breakpoint
CREATE TABLE "delivery_attempts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"delivery_id" uuid NOT NULL,
	"attempt_number" integer NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"outcome" "attempt_outcome",
	"response_status" integer,
	"response_snippet" text,
	"error" text,
	"resolved_address" text,
	"duration_ms" integer,
	CONSTRAINT "delivery_attempts_delivery_id_attempt_number_unique" UNIQUE("delivery_id","attempt_number"),
	CONSTRAINT "delivery_attempts_attempt_number_positive" CHECK ("delivery_attempts"."attempt_number" > 0),
	CONSTRAINT "delivery_attempts_outcome_matches_finished_at" CHECK (("delivery_attempts"."outcome" IS NULL) = ("delivery_attempts"."finished_at" IS NULL)),
	CONSTRAINT "delivery_attempts_response_snippet_length" CHECK (char_length("delivery_attempts"."response_snippet") <= 2048)
);
--> statement-breakpoint
ALTER TABLE "delivery_attempts" ADD CONSTRAINT "delivery_attempts_delivery_id_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."deliveries"("id") ON DELETE no action ON UPDATE no action;