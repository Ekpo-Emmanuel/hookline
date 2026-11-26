/** Data migrations, run against rows that existed before them. */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterEach, describe, expect, it } from 'vitest';
import { runMigrations } from './run-migrations.js';
import { createTestDatabase, type TestDatabase } from './test-database.js';

let database: TestDatabase | undefined;
const folders: string[] = [];

afterEach(async () => {
  await database?.drop();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A copy of the migrations that stops after the first `count`. */
function migrationsUpTo(count: number): string {
  const folder = mkdtempSync(join(tmpdir(), 'hookline-migrations-'));
  folders.push(folder);
  cpSync(fileURLToPath(new URL('../drizzle', import.meta.url)), folder, { recursive: true });
  const journalPath = join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: unknown[] };
  writeFileSync(
    journalPath,
    JSON.stringify({ ...journal, entries: journal.entries.slice(0, count) }),
  );
  return folder;
}

describe('the dead-letter columns migration', () => {
  it('fills dead_at and dead_reason for deliveries that were already dead', async () => {
    database = await createTestDatabase({ migrate: false });
    const { db } = database;
    await migrate(db, { migrationsFolder: migrationsUpTo(4) });
    await db.execute(sql`
      WITH s AS (
        INSERT INTO sources (workspace_id, name, provider, ingest_token_hash)
        SELECT id, 's', 'stripe', 'h' FROM workspaces RETURNING id, workspace_id
      ), d AS (
        INSERT INTO destinations (workspace_id, name, url, signing_secret_encrypted)
        SELECT workspace_id, n, 'https://example.com/', 'x'
        FROM s, unnest(ARRAY['with attempt', 'without attempt', 'pending']) n RETURNING id, name
      ), e AS (
        INSERT INTO events (source_id, provider_event_id, event_type, raw_body, headers)
        SELECT id, 'evt', 't', ''::bytea, '{}' FROM s RETURNING id
      )
      INSERT INTO deliveries (event_id, destination_id, status, attempt_count, next_attempt_at, created_at)
      SELECT e.id, d.id,
        CASE WHEN d.name = 'pending' THEN 'pending' ELSE 'dead' END::delivery_status,
        1, CASE WHEN d.name = 'pending' THEN now() END, '2026-01-01T00:00:00Z'
      FROM e, d`);
    await db.execute(sql`
      INSERT INTO delivery_attempts (delivery_id, attempt_number, outcome, finished_at)
      SELECT x.id, 1, 'http_error', '2026-01-02T00:00:00Z'
      FROM deliveries x JOIN destinations d ON d.id = x.destination_id WHERE d.name = 'with attempt'`);

    await runMigrations(db);

    const { rows } = await db.execute(sql`
      SELECT d.name, to_char(x.dead_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS died,
             x.dead_reason AS reason, x.attempt_budget_base AS base, x.replay_count AS replays
      FROM deliveries x JOIN destinations d ON d.id = x.destination_id ORDER BY d.name`);
    expect(rows).toEqual([
      { name: 'pending', died: null, reason: null, base: 0, replays: 0 },
      {
        name: 'with attempt',
        died: '2026-01-02',
        reason: 'attempts_exhausted',
        base: 0,
        replays: 0,
      },
      // Without a finished attempt, the creation time is the best that is known.
      {
        name: 'without attempt',
        died: '2026-01-01',
        reason: 'attempts_exhausted',
        base: 0,
        replays: 0,
      },
    ]);
  });
});

describe('the workspace columns migration', () => {
  /** Two workspaces, each with one event and its delivery, as stored before. */
  async function seedBefore(db: TestDatabase['db']) {
    await migrate(db, { migrationsFolder: migrationsUpTo(9) });
    await db.execute(sql`INSERT INTO workspaces (name) VALUES ('other')`);
    await db.execute(sql`
      WITH s AS (
        INSERT INTO sources (workspace_id, name, provider, ingest_token_hash)
        SELECT id, name, 'stripe', name FROM workspaces RETURNING id, workspace_id, name
      ), d AS (
        INSERT INTO destinations (workspace_id, name, url, signing_secret_encrypted)
        SELECT id, name, 'https://example.com/', 'x' FROM workspaces RETURNING id, workspace_id
      ), e AS (
        INSERT INTO events (source_id, provider_event_id, event_type, raw_body, headers)
        SELECT id, name, 't', ''::bytea, '{}' FROM s RETURNING id, source_id
      )
      INSERT INTO deliveries (event_id, destination_id)
      SELECT e.id, d.id FROM e JOIN s ON s.id = e.source_id
      JOIN d ON d.workspace_id = s.workspace_id`);
  }

  it("gives each event and delivery its source's workspace", async () => {
    database = await createTestDatabase({ migrate: false });
    const { db } = database;
    await seedBefore(db);

    await runMigrations(db);

    const { rows } = await db.execute(sql`
      SELECT w.name, count(*)::int AS deliveries,
             bool_and(e.workspace_id = s.workspace_id
                      AND x.workspace_id = s.workspace_id) AS matches
      FROM deliveries x JOIN events e ON e.id = x.event_id
      JOIN sources s ON s.id = e.source_id JOIN workspaces w ON w.id = x.workspace_id
      GROUP BY w.name ORDER BY w.name`);
    expect(rows).toEqual([
      { name: 'Default', deliveries: 1, matches: true },
      { name: 'other', deliveries: 1, matches: true },
    ]);
  });

  it('stops, changing nothing, if a delivery already crosses workspaces', async () => {
    database = await createTestDatabase({ migrate: false });
    const { db } = database;
    await seedBefore(db);
    // Possible before this migration, by a manual write only.
    await db.execute(sql`
      UPDATE deliveries SET destination_id = (
        SELECT d.id FROM destinations d JOIN workspaces w ON w.id = d.workspace_id
        WHERE w.name = 'other')
      WHERE event_id = (SELECT id FROM events WHERE provider_event_id = 'Default')`);

    await expect(runMigrations(db)).rejects.toMatchObject({
      cause: { constraint: 'deliveries_destination_same_workspace_fk' },
    });

    const { rows } = await db.execute(sql`
      SELECT count(*)::int AS columns FROM information_schema.columns
      WHERE table_name IN ('events', 'deliveries') AND column_name = 'workspace_id'`);
    expect(rows).toEqual([{ columns: 0 }]);
  });
});

describe('destination circuits', () => {
  it('exist for destinations created before and after the migration', async () => {
    database = await createTestDatabase({ migrate: false });
    const { db } = database;
    await migrate(db, { migrationsFolder: migrationsUpTo(6) });
    const insert = (name: string) =>
      db.execute(sql`
        INSERT INTO destinations (workspace_id, name, url, signing_secret_encrypted)
        SELECT id, ${name}, 'https://example.com/', 'x' FROM workspaces`);
    await insert('before');

    await runMigrations(db);
    await insert('after');

    const { rows } = await db.execute(sql`
      SELECT d.name, c.state, c.consecutive_failures AS failures, c.paused_at AS paused
      FROM destinations d LEFT JOIN destination_circuits c ON c.destination_id = d.id
      ORDER BY d.name`);
    expect(rows).toEqual([
      { name: 'after', state: 'closed', failures: 0, paused: null },
      { name: 'before', state: 'closed', failures: 0, paused: null },
    ]);
  });
});
