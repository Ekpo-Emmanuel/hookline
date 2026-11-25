import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/index.js';

// A named type, so that other packages can refer to it in their declarations.
export type Database = NodePgDatabase<typeof schema>;

/** Column names are snake_case in Postgres and camelCase in TypeScript. */
export function createDatabase(
  connectionString: string,
  { max = 10 }: { max?: number } = {},
): { db: Database; pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString, max });
  const db = drizzle({ client: pool, schema, casing: 'snake_case' });
  return { db, pool };
}
