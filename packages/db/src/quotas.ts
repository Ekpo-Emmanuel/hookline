/** How much of each thing one workspace may have. */
import { sql } from 'drizzle-orm';
import type { Database } from './client.js';

export const QUOTAS = { sources: 20, destinations: 20, activeApiKeys: 10 } as const;

export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export class QuotaExceededError extends Error {
  constructor(what: string, limit: number) {
    super(`This workspace already has ${String(limit)} ${what}, which is the limit`);
    this.name = 'QuotaExceededError';
  }
}

/**
 * Inserts only if the workspace has room. Creations of one workspace take turns on its
 * row, so that two together cannot both take the last place. The lock does not block
 * the inserts that only refer to the workspace, such as ingest's.
 */
export function insertWithinQuota<T>(
  db: Database,
  workspaceId: string,
  {
    what,
    limit,
    count,
    insert,
  }: {
    what: string;
    limit: number;
    count: (tx: Transaction) => Promise<number>;
    insert: (tx: Transaction) => Promise<T>;
  },
): Promise<T> {
  return db.transaction(
    async (tx) => {
      await tx.execute(sql`SELECT 1 FROM workspaces WHERE id = ${workspaceId} FOR NO KEY UPDATE`);
      if ((await count(tx)) >= limit) throw new QuotaExceededError(what, limit);
      return insert(tx);
    },
    // The count must see what the previous holder of the lock committed.
    { isolationLevel: 'read committed' },
  );
}
