-- Every destination has exactly one circuit row. Claims lock it, so a missing row would
-- stop deliveries. A trigger covers every way of inserting a destination.
CREATE FUNCTION create_destination_circuit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "destination_circuits" ("destination_id") VALUES (NEW."id");
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER destinations_create_circuit
AFTER INSERT ON "destinations"
FOR EACH ROW EXECUTE FUNCTION create_destination_circuit();--> statement-breakpoint
INSERT INTO "destination_circuits" ("destination_id")
SELECT "id" FROM "destinations"
ON CONFLICT ("destination_id") DO NOTHING;
