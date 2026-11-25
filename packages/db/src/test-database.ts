import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createDatabase, type Database } from './client.js';
import { runMigrations } from './run-migrations.js';

export interface TestDatabase {
  db: Database;
  url: string;
  drop: () => Promise<void>;
}

/**
 * Creates a migrated throwaway database on the server in DATABASE_URL, so that
 * tests never touch development data. It fails, rather than skips, without Postgres.
 */
export async function createTestDatabase({ migrate = true } = {}): Promise<TestDatabase> {
  const adminUrl = process.env['DATABASE_URL'];
  if (!adminUrl) {
    throw new Error('DATABASE_URL is not set. Copy .env.example to .env.');
  }

  const name = `hookline_test_${randomBytes(6).toString('hex')}`;
  await runAsAdmin(adminUrl, `CREATE DATABASE ${name}`);

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const { db, pool } = createDatabase(url.toString());

  // pool.end() can resolve before every connection has closed. The forced drop then
  // terminates a straggler. pg-pool reports that as an 'error' event on the pool, which
  // ends the process if nothing listens. Only that is ignored, and only once the drop
  // has started.
  let dropping = false;
  pool.on('error', (error) => {
    const terminated = 'code' in error && error.code === '57P01';
    if (!(dropping && terminated)) throw error;
  });

  const drop = async () => {
    dropping = true;
    await pool.end();
    await runAsAdmin(adminUrl, `DROP DATABASE ${name} WITH (FORCE)`);
  };

  try {
    if (migrate) await runMigrations(db);
  } catch (error) {
    await drop();
    throw error;
  }

  return { db, url: url.toString(), drop };
}

async function runAsAdmin(connectionString: string, statement: string): Promise<void> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}
