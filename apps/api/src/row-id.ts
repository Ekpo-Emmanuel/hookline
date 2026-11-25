import type { Database } from '@hookline/db';
import { sql } from 'drizzle-orm';

/** A new ID, needed before the insert because encrypted secrets are bound to it. */
export async function newRowId(db: Database): Promise<string> {
  const { rows } = await db.execute<{ id: string }>(sql`SELECT uuidv7() AS id`);
  return single(rows).id;
}

export function single<T>(rows: T[]): T {
  const [row] = rows;
  if (!row) throw new Error('Expected the query to return a row');
  return row;
}
