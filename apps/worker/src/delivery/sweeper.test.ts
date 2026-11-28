import { createDatabase, type Database } from '@hookline/db';
import { createTestDatabase, type TestDatabase } from '@hookline/db/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDelivery } from '../testing/fixtures.js';
import { sweepOffers } from './sweeper.js';

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

describe('the sweep', () => {
  it('turns just-in-time compilation off for its own transaction, and no longer', async () => {
    const id = await createDelivery(database.db);
    // One connection, so that what follows runs where the sweep ran.
    const { db, pool } = createDatabase(database.url, { max: 1 });
    const jit = async (on: Pick<Database, 'execute'>) =>
      (await on.execute<{ jit: string }>(sql`SHOW jit`)).rows[0]?.jit;
    let during: string | undefined;
    // The real transaction, looked into after the sweep's own statements.
    const watched = {
      transaction: (work: (tx: unknown) => Promise<unknown>) =>
        db.transaction(async (tx) => {
          const result = await work(tx);
          during = await jit(tx);
          return result;
        }),
    } as unknown as Database;
    try {
      const before = await jit(db);

      const offers = await sweepOffers(watched);

      expect(offers.map((offer) => offer.deliveryId)).toEqual([id]);
      expect(before).toBe('on');
      expect(during).toBe('off');
      expect(await jit(db)).toBe('on');
    } finally {
      await pool.end();
    }
  });
});
