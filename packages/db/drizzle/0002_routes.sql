-- Reordered by hand: the unique constraints must exist before the composite foreign
-- keys that reference them. drizzle-kit generated them last.
CREATE TABLE "routes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"destination_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "routes_source_id_destination_id_unique" UNIQUE("source_id","destination_id")
);
--> statement-breakpoint
ALTER TABLE "destinations" ADD CONSTRAINT "destinations_workspace_id_id_unique" UNIQUE("workspace_id","id");--> statement-breakpoint
ALTER TABLE "sources" ADD CONSTRAINT "sources_workspace_id_id_unique" UNIQUE("workspace_id","id");--> statement-breakpoint
DROP INDEX "destinations_workspace_id_index";--> statement-breakpoint
DROP INDEX "sources_workspace_id_index";--> statement-breakpoint
ALTER TABLE "sources" ALTER COLUMN "signing_secret_encrypted" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "routes" ADD CONSTRAINT "routes_source_same_workspace_fk" FOREIGN KEY ("workspace_id","source_id") REFERENCES "public"."sources"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routes" ADD CONSTRAINT "routes_destination_same_workspace_fk" FOREIGN KEY ("workspace_id","destination_id") REFERENCES "public"."destinations"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "routes_destination_id_index" ON "routes" USING btree ("destination_id");
