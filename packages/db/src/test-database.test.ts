/**
 * Reproduces a failure seen in CI: `pool.end()` resolved while a connection was still
 * closing, the forced drop terminated it, and the error was not handled.
 */
import net from 'node:net';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestDatabase } from './test-database.js';

/**
 * A TCP proxy to Postgres that can stop forwarding what existing connections send. A
 * held connection's goodbye never arrives, so Postgres still has it open when it is
 * terminated, and its termination message still reaches the client.
 */
async function startHoldingProxy(databaseUrl: string) {
  const target = new URL(databaseUrl);
  const held = new Set<net.Socket>();
  const sockets = new Set<net.Socket>();
  // Half-open, so that a client's goodbye does not close the way back to it.
  const server = net.createServer({ allowHalfOpen: true }, (client) => {
    const upstream = net.connect(Number(target.port || 5432), target.hostname);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => undefined);
    }
    client.on('data', (data) => {
      if (!held.has(client)) upstream.write(data);
    });
    client.on('end', () => {
      if (!held.has(client)) upstream.end();
    });
    upstream.pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const url = new URL(databaseUrl);
  url.hostname = '127.0.0.1';
  url.port = String((server.address() as net.AddressInfo).port);

  return {
    url: url.toString(),
    /** Affects only connections that are open now. */
    holdOpenConnections: () => {
      for (const socket of sockets) held.add(socket);
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const uncaught: unknown[] = [];
const record = (error: unknown) => uncaught.push(error);

afterEach(() => {
  process.off('uncaughtException', record);
  vi.unstubAllEnvs();
});

describe('dropping a test database', () => {
  it('does not report the termination of a connection that is still closing', async () => {
    const directUrl = process.env['DATABASE_URL'] ?? '';
    const proxy = await startHoldingProxy(directUrl);
    vi.stubEnv('DATABASE_URL', proxy.url);
    const database = await createTestDatabase();
    const { rows } = await database.db.execute<{ pid: number }>(
      sql`SELECT pg_backend_pid() AS pid`,
    );
    process.on('uncaughtException', record);

    proxy.holdOpenConnections();
    // The forced drop inside terminates the held connection.
    await database.drop();
    // The termination message arrives after the drop has returned.
    await new Promise((resolve) => setTimeout(resolve, 500));
    await proxy.close();

    expect(rows).toHaveLength(1);
    expect(uncaught).toEqual([]);
  });

  it('still reports a connection terminated before the drop', async () => {
    const database = await createTestDatabase();
    const { rows } = await database.db.execute<{ pid: number }>(
      sql`SELECT pg_backend_pid() AS pid`,
    );
    uncaught.length = 0;
    process.on('uncaughtException', record);

    const other = new pg.Client({ connectionString: database.url });
    await other.connect();
    await other.query('SELECT pg_terminate_backend($1)', [rows[0]?.pid]);
    await other.end();
    await vi.waitFor(() => {
      expect(uncaught).toMatchObject([{ code: '57P01' }]);
    });

    await database.drop();
  });
});
