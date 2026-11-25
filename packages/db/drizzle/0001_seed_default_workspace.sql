-- The id must match DEFAULT_WORKSPACE_ID in src/default-workspace.ts.
INSERT INTO "workspaces" ("id", "name")
VALUES ('00000000-0000-7000-8000-000000000001', 'Default')
ON CONFLICT ("id") DO NOTHING;
