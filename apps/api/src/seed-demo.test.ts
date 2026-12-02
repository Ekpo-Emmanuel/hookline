/** The demo seed, against a real API on a throwaway database. */
import { type Database, DEFAULT_WORKSPACE_ID, seedDemo, seedLocalDevUser } from '@hookline/db';
import { assertLocalApiUrl } from '@hookline/db';
import { LOCAL_DEV_WORKSPACE } from '@hookline/shared/local-only';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApp } from './test-app.js';

let app: Awaited<ReturnType<typeof startTestApp>>;

beforeAll(async () => {
  app = await startTestApp({
    PUBLIC_BASE_URL: 'http://127.0.0.1:3000',
    LOCAL_ONLY_DELIVERY_HOSTS: 'sink:4000',
  });
});

afterAll(async () => {
  await app.stop();
});

beforeEach(async () => {
  const workspace = sql`${LOCAL_DEV_WORKSPACE.id}`;
  // Children first: the keys that join rows to a workspace stop a plain delete.
  for (const statement of [
    sql`DELETE FROM delivery_attempts WHERE delivery_id IN (SELECT id FROM deliveries WHERE workspace_id = ${workspace})`,
    sql`DELETE FROM deliveries WHERE workspace_id = ${workspace}`,
    sql`DELETE FROM events WHERE workspace_id = ${workspace}`,
    sql`DELETE FROM routes WHERE workspace_id = ${workspace}`,
    sql`DELETE FROM sources WHERE workspace_id = ${workspace}`,
    sql`DELETE FROM destination_circuits WHERE destination_id IN (SELECT id FROM destinations WHERE workspace_id = ${workspace})`,
    sql`DELETE FROM destinations WHERE workspace_id = ${workspace}`,
    sql`DELETE FROM api_keys WHERE workspace_id = ${workspace}`,
  ]) {
    await app.db.execute(statement);
  }
  await seedLocalDevUser(app.db);
});

const count = async (db: Database, query: ReturnType<typeof sql>) =>
  (await db.execute<{ n: number }>(query)).rows[0]?.n;
const inWorkspace = (table: string) =>
  count(
    app.db,
    sql`SELECT count(*)::int AS n FROM ${sql.raw(table)} WHERE workspace_id = ${LOCAL_DEV_WORKSPACE.id}`,
  );
const activeKeys = () =>
  count(
    app.db,
    sql`SELECT count(*)::int AS n FROM api_keys
        WHERE workspace_id = ${LOCAL_DEV_WORKSPACE.id} AND revoked_at IS NULL`,
  );

describe('seeding the demo workspace', () => {
  it('makes the sources, destinations, routes, events and deliveries', async () => {
    const summary = await seedDemo({ db: app.db, apiUrl: app.baseUrl });

    expect(summary).toEqual({ created: true, sources: 2, destinations: 2, routes: 3, events: 7 });
    expect(await inWorkspace('sources')).toBe(2);
    expect(await inWorkspace('destinations')).toBe(2);
    expect(await inWorkspace('routes')).toBe(3);
    expect(await inWorkspace('events')).toBe(7);
    // Four GitHub events to two routes, three Stripe events to one.
    expect(await inWorkspace('deliveries')).toBe(11);
  });

  it('keeps everything in the demo workspace', async () => {
    await seedDemo({ db: app.db, apiUrl: app.baseUrl });

    for (const table of ['sources', 'destinations', 'events', 'deliveries']) {
      expect(
        await count(
          app.db,
          sql`SELECT count(*)::int AS n FROM ${sql.raw(table)} WHERE workspace_id = ${DEFAULT_WORKSPACE_ID}`,
        ),
      ).toBe(0);
    }
  });

  it('points the destinations at the sink, one of them at the path that always fails', async () => {
    await seedDemo({ db: app.db, apiUrl: app.baseUrl, sinkUrl: 'http://sink:4000' });

    const { rows } = await app.db.execute<{ url: string }>(
      sql`SELECT url FROM destinations WHERE workspace_id = ${LOCAL_DEV_WORKSPACE.id} ORDER BY url`,
    );
    expect(rows.map((row) => row.url)).toEqual(['http://sink:4000/fail', 'http://sink:4000/hook']);
  });

  it('stores the events as signed, which the API verified', async () => {
    await seedDemo({ db: app.db, apiUrl: app.baseUrl });

    const { rows } = await app.db.execute<{ event_type: string }>(
      sql`SELECT event_type FROM events WHERE workspace_id = ${LOCAL_DEV_WORKSPACE.id}
          ORDER BY event_type`,
    );
    expect(rows.map((row) => row.event_type)).toEqual([
      'charge.succeeded',
      'invoice.paid',
      'issues',
      'payment_intent.created',
      'pull_request',
      'push',
      'star',
    ]);
  });

  it('does nothing the second time', async () => {
    await seedDemo({ db: app.db, apiUrl: app.baseUrl });

    const again = await seedDemo({ db: app.db, apiUrl: app.baseUrl });

    expect(again.created).toBe(false);
    expect(await inWorkspace('sources')).toBe(2);
    expect(await inWorkspace('events')).toBe(7);
    expect(await inWorkspace('deliveries')).toBe(11);
  });

  it('leaves no API key that works, after it succeeds', async () => {
    await seedDemo({ db: app.db, apiUrl: app.baseUrl });
    expect(await activeKeys()).toBe(0);
    await seedDemo({ db: app.db, apiUrl: app.baseUrl });
    expect(await activeKeys()).toBe(0);
  });

  it('leaves no API key that works, after it fails', async () => {
    await expect(seedDemo({ db: app.db, apiUrl: 'http://127.0.0.1:1' })).rejects.toThrow();
    expect(await activeKeys()).toBe(0);
    expect(await inWorkspace('sources')).toBe(0);
  });

  it('names no key, secret or ingest URL in what it logs or throws', async () => {
    const lines: string[] = [];
    await seedDemo({ db: app.db, apiUrl: app.baseUrl, log: (line) => lines.push(line) });
    const failure = await seedDemo({ db: app.db, apiUrl: 'http://127.0.0.1:1' }).then(
      () => '',
      (error: unknown) => String(error),
    );

    const text = [...lines, failure].join('\n');
    expect(text).not.toMatch(/hlk_|whsec_|\/i\/|sha256=/);
  });

  it('stops, and revokes its key, when the API refuses an event', async () => {
    // A destination that the API refuses: not on the allowed list.
    const failure = await seedDemo({
      db: app.db,
      apiUrl: app.baseUrl,
      sinkUrl: 'http://elsewhere:4000',
    }).catch((error: unknown) => String(error));

    expect(failure).toContain('answered 400');
    // What the API answered is never repeated, and neither is the key that it refused.
    expect(failure).not.toMatch(/hlk_|Bearer|elsewhere/);
    expect(await activeKeys()).toBe(0);
  });
});

describe('where the API key may be sent', () => {
  it.each([
    'http://127.0.0.1:3000',
    'http://localhost:3000',
    'http://[::1]:3000',
    'http://api:3000',
    'http://api:3000/',
  ])('allows %s', (url) => {
    expect(() => assertLocalApiUrl(url)).not.toThrow();
  });

  it.each([
    'https://api.example.com',
    'http://api.example.com:3000',
    'http://apix:3000',
    'http://sink:3000',
    'http://postgres:5432',
    'http://127.0.0.2:3000',
    'http://0.0.0.0:3000',
    'http://user:secret@api:3000',
    'http://user@api:3000',
    'http://:secret@api:3000',
    'http://api:3000/sources',
    'http://api:3000/?x=1',
    'ftp://api:3000',
    'api:3000',
    '',
  ])('refuses %s', (url) => {
    expect(() => assertLocalApiUrl(url)).toThrow('SEED_API_URL');
  });

  it('refuses before it makes a key', async () => {
    await expect(seedDemo({ db: app.db, apiUrl: 'https://api.example.com' })).rejects.toThrow(
      'SEED_API_URL',
    );
    expect(await inWorkspace('sources')).toBe(0);
    expect(
      await count(
        app.db,
        sql`SELECT count(*)::int AS n FROM api_keys WHERE workspace_id = ${LOCAL_DEV_WORKSPACE.id}`,
      ),
    ).toBe(0);
  });
});
