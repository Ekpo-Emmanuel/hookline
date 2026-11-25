DROP INDEX "deliveries_destination_id_index";--> statement-breakpoint
CREATE INDEX "deliveries_created_at_id_index" ON "deliveries" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "deliveries_destination_id_created_at_id_index" ON "deliveries" USING btree ("destination_id","created_at","id");--> statement-breakpoint
CREATE INDEX "deliveries_dead_at_id_index" ON "deliveries" USING btree ("dead_at","id") WHERE "deliveries"."status" = 'dead';--> statement-breakpoint
CREATE INDEX "deliveries_pending_created_at_id_index" ON "deliveries" USING btree ("created_at","id") WHERE "deliveries"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "events_received_at_id_index" ON "events" USING btree ("received_at","id");--> statement-breakpoint
CREATE INDEX "events_event_type_received_at_id_index" ON "events" USING btree ("event_type","received_at","id");