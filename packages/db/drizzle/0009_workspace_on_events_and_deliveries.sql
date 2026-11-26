-- Reordered by hand, with the backfill added. drizzle-kit added NOT NULL columns to
-- tables that may hold rows, and created foreign keys before the unique constraint that
-- one of them references. The whole migration runs in one transaction. Stop the API and
-- the worker first: it rewrites every event and delivery row.
ALTER TABLE "deliveries" ADD COLUMN "workspace_id" uuid;
--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "workspace_id" uuid;
--> statement-breakpoint
UPDATE "events" e SET "workspace_id" = s."workspace_id"
FROM "sources" s WHERE s."id" = e."source_id";
--> statement-breakpoint
UPDATE "deliveries" d SET "workspace_id" = e."workspace_id"
FROM "events" e WHERE e."id" = d."event_id";
--> statement-breakpoint
ALTER TABLE "events" ALTER COLUMN "workspace_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "deliveries" ALTER COLUMN "workspace_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_workspace_id_id_unique" UNIQUE("workspace_id","id");
--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_event_same_workspace_fk" FOREIGN KEY ("workspace_id","event_id") REFERENCES "public"."events"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_destination_same_workspace_fk" FOREIGN KEY ("workspace_id","destination_id") REFERENCES "public"."destinations"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_source_same_workspace_fk" FOREIGN KEY ("workspace_id","source_id") REFERENCES "public"."sources"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "deliveries" DROP CONSTRAINT "deliveries_event_id_events_id_fk";
--> statement-breakpoint
ALTER TABLE "deliveries" DROP CONSTRAINT "deliveries_destination_id_destinations_id_fk";
--> statement-breakpoint
ALTER TABLE "events" DROP CONSTRAINT "events_source_id_sources_id_fk";
--> statement-breakpoint
CREATE INDEX "deliveries_workspace_id_created_at_id_index" ON "deliveries" USING btree ("workspace_id","created_at","id");
--> statement-breakpoint
CREATE INDEX "deliveries_workspace_id_dead_at_id_index" ON "deliveries" USING btree ("workspace_id","dead_at","id") WHERE "deliveries"."status" = 'dead';
--> statement-breakpoint
CREATE INDEX "events_workspace_id_received_at_id_index" ON "events" USING btree ("workspace_id","received_at","id");
--> statement-breakpoint
CREATE INDEX "events_workspace_id_event_type_received_at_id_index" ON "events" USING btree ("workspace_id","event_type","received_at","id");
--> statement-breakpoint
DROP INDEX "deliveries_created_at_id_index";
--> statement-breakpoint
DROP INDEX "deliveries_dead_at_id_index";
--> statement-breakpoint
DROP INDEX "events_received_at_id_index";
--> statement-breakpoint
DROP INDEX "events_event_type_received_at_id_index";
