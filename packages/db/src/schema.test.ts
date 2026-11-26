import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_WORKSPACE_ID } from './default-workspace.js';
import { runMigrations } from './run-migrations.js';
import {
  deliveries,
  deliveryAttempts,
  destinations,
  events,
  routes,
  sources,
  workspaces,
} from './schema/index.js';
import { createTestDatabase } from './test-database.js';

let testDatabase: Awaited<ReturnType<typeof createTestDatabase>>;
let db: typeof testDatabase.db;

beforeAll(async () => {
  testDatabase = await createTestDatabase();
  db = testDatabase.db;
});

afterAll(async () => {
  await testDatabase.drop();
});

function one<T>(rows: T[]): T {
  const [row] = rows;
  if (!row) throw new Error('expected a row');
  return row;
}

/** Drizzle wraps driver errors, so the Postgres constraint name is on `cause`. */
const violates = (constraint: string) => ({ cause: { constraint } });

const sourceValues = () => ({
  workspaceId: DEFAULT_WORKSPACE_ID,
  name: 'source',
  provider: 'stripe' as const,
  ingestTokenHash: randomUUID(),
  signingSecretEncrypted: 'ciphertext',
});

const eventValues = (sourceId: string, providerEventId: string = randomUUID()) => ({
  workspaceId: DEFAULT_WORKSPACE_ID,
  sourceId,
  providerEventId,
  eventType: 'invoice.paid',
  rawBody: Buffer.from('{}'),
  headers: {},
});

const createSource = async () => one(await db.insert(sources).values(sourceValues()).returning());

async function createDeliveryTarget() {
  const source = await createSource();
  const event = one(await db.insert(events).values(eventValues(source.id)).returning());
  const destination = one(
    await db
      .insert(destinations)
      .values({
        workspaceId: DEFAULT_WORKSPACE_ID,
        name: 'destination',
        url: 'https://example.com/hook',
        signingSecretEncrypted: 'ciphertext',
      })
      .returning(),
  );
  return { workspaceId: DEFAULT_WORKSPACE_ID, eventId: event.id, destinationId: destination.id };
}

describe('migrations', () => {
  it('seed exactly one default workspace', async () => {
    const rows = await db.select().from(workspaces);

    expect(rows.map((row) => row.id)).toEqual([DEFAULT_WORKSPACE_ID]);
  });

  it('can run again without changing anything', async () => {
    await runMigrations(db);

    expect(await db.select().from(workspaces)).toHaveLength(1);
  });
});

describe('sources and destinations', () => {
  it('require an existing workspace', async () => {
    const insert = db.insert(sources).values({ ...sourceValues(), workspaceId: randomUUID() });

    await expect(insert).rejects.toMatchObject(violates('sources_workspace_id_workspaces_id_fk'));
  });

  it('do not share an ingest token hash', async () => {
    const source = await createSource();
    const insert = db
      .insert(sources)
      .values({ ...sourceValues(), ingestTokenHash: source.ingestTokenHash });

    await expect(insert).rejects.toMatchObject(violates('sources_ingest_token_hash_unique'));
  });
});

describe('routes', () => {
  async function createPair(workspaceId: string) {
    const source = one(
      await db
        .insert(sources)
        .values({ ...sourceValues(), workspaceId })
        .returning(),
    );
    const destination = one(
      await db
        .insert(destinations)
        .values({
          workspaceId,
          name: 'destination',
          url: 'https://example.com/hook',
          signingSecretEncrypted: 'ciphertext',
        })
        .returning(),
    );
    return { workspaceId, sourceId: source.id, destinationId: destination.id };
  }

  async function createTwoWorkspaces() {
    const other = one(await db.insert(workspaces).values({ name: 'Other' }).returning());
    const mine = await createPair(DEFAULT_WORKSPACE_ID);
    const theirs = await createPair(other.id);
    // The seed test expects only the default workspace, so it runs before this one.
    return { mine, theirs };
  }

  it('link a source and destination of the same workspace', async () => {
    await db.insert(routes).values(await createPair(DEFAULT_WORKSPACE_ID));
  });

  it('cannot link to a destination in another workspace', async () => {
    const { mine, theirs } = await createTwoWorkspaces();

    await expect(
      db.insert(routes).values({ ...mine, destinationId: theirs.destinationId }),
    ).rejects.toMatchObject(violates('routes_destination_same_workspace_fk'));
  });

  it('cannot link from a source in another workspace', async () => {
    const { mine, theirs } = await createTwoWorkspaces();

    await expect(
      db.insert(routes).values({ ...mine, sourceId: theirs.sourceId }),
    ).rejects.toMatchObject(violates('routes_source_same_workspace_fk'));
  });

  it('stop a routed destination from moving to another workspace', async () => {
    const { mine, theirs } = await createTwoWorkspaces();
    await db.insert(routes).values(mine);

    await expect(
      db
        .update(destinations)
        .set({ workspaceId: theirs.workspaceId })
        .where(eq(destinations.id, mine.destinationId)),
    ).rejects.toMatchObject(violates('routes_destination_same_workspace_fk'));
  });

  it.each([
    ['an event in another workspace than its source', 'event', 'events_source_same_workspace_fk'],
    [
      'a delivery to a destination in another workspace',
      'destination',
      'deliveries_destination_same_workspace_fk',
    ],
    [
      'a delivery of an event from another workspace',
      'eventOfOther',
      'deliveries_event_same_workspace_fk',
    ],
  ])('leave no way to store %s', async (_name, attempt, constraint) => {
    const { mine, theirs } = await createTwoWorkspaces();
    const eventOf = async (pair: typeof mine) =>
      one(
        await db
          .insert(events)
          .values({ ...eventValues(pair.sourceId), workspaceId: pair.workspaceId })
          .returning(),
      );
    const write = async () => {
      if (attempt === 'event') {
        return db
          .insert(events)
          .values({ ...eventValues(theirs.sourceId), workspaceId: mine.workspaceId });
      }
      const event = await eventOf(attempt === 'destination' ? mine : theirs);
      return db.insert(deliveries).values({
        workspaceId: mine.workspaceId,
        eventId: event.id,
        destinationId: (attempt === 'destination' ? theirs : mine).destinationId,
      });
    };

    await expect(write()).rejects.toMatchObject(violates(constraint));
  });

  it('are unique per source and destination', async () => {
    const pair = await createPair(DEFAULT_WORKSPACE_ID);
    await db.insert(routes).values(pair);

    await expect(db.insert(routes).values(pair)).rejects.toMatchObject(
      violates('routes_source_id_destination_id_unique'),
    );
  });
});

describe('events', () => {
  it('rejects a repeated provider event ID for the same source', async () => {
    const source = await createSource();
    await db.insert(events).values(eventValues(source.id, 'evt_1'));

    await expect(db.insert(events).values(eventValues(source.id, 'evt_1'))).rejects.toMatchObject(
      violates('events_source_id_provider_event_id_unique'),
    );
  });

  it('allows the same provider event ID on different sources', async () => {
    const first = await createSource();
    const second = await createSource();

    await db.insert(events).values(eventValues(first.id, 'evt_shared'));
    await db.insert(events).values(eventValues(second.id, 'evt_shared'));
  });

  it('stores only one of many concurrent duplicates', async () => {
    const source = await createSource();

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        db
          .insert(events)
          .values(eventValues(source.id, 'evt_race'))
          .onConflictDoNothing({ target: [events.sourceId, events.providerEventId] })
          .returning({ id: events.id }),
      ),
    );

    expect(results.flat()).toHaveLength(1);
    expect(await db.select().from(events).where(eq(events.sourceId, source.id))).toHaveLength(1);
  });

  it('rejects an empty provider event ID', async () => {
    const source = await createSource();

    await expect(db.insert(events).values(eventValues(source.id, ''))).rejects.toMatchObject(
      violates('events_provider_event_id_not_empty'),
    );
  });

  it('returns the raw body byte for byte', async () => {
    const source = await createSource();
    // Includes a NUL and bytes that are not valid UTF-8.
    const rawBody = Buffer.from([0x7b, 0x00, 0xff, 0xfe, 0x0d, 0x0a, 0x20, 0x7d]);

    const inserted = one(
      await db
        .insert(events)
        .values({ ...eventValues(source.id), rawBody })
        .returning(),
    );
    const stored = one(await db.select().from(events).where(eq(events.id, inserted.id)));

    expect(stored.rawBody.equals(rawBody)).toBe(true);
  });
});

describe('deliveries', () => {
  it('start pending and immediately due', async () => {
    const delivery = one(
      await db
        .insert(deliveries)
        .values(await createDeliveryTarget())
        .returning(),
    );

    expect(delivery).toMatchObject({
      status: 'pending',
      attemptCount: 0,
      lockedUntil: null,
      deliveredAt: null,
    });
    // Both columns default to now() in the same statement.
    expect(delivery.nextAttemptAt).toEqual(delivery.createdAt);
  });

  it('are unique per event and destination', async () => {
    const target = await createDeliveryTarget();
    await db.insert(deliveries).values(target);

    await expect(db.insert(deliveries).values(target)).rejects.toMatchObject(
      violates('deliveries_event_id_destination_id_unique'),
    );
  });

  it('cannot be pending without a due time', async () => {
    const target = await createDeliveryTarget();

    await expect(
      db.insert(deliveries).values({ ...target, nextAttemptAt: null }),
    ).rejects.toMatchObject(violates('deliveries_pending_has_next_attempt_at'));
  });

  it('cannot be delivered without a delivery time', async () => {
    const target = await createDeliveryTarget();

    await expect(
      db.insert(deliveries).values({ ...target, status: 'delivered' }),
    ).rejects.toMatchObject(violates('deliveries_delivered_at_matches_status'));
  });

  it('cannot have a delivery time unless delivered', async () => {
    const target = await createDeliveryTarget();

    await expect(
      db.insert(deliveries).values({ ...target, deliveredAt: new Date() }),
    ).rejects.toMatchObject(violates('deliveries_delivered_at_matches_status'));
  });

  it('cannot have a negative attempt count', async () => {
    const target = await createDeliveryTarget();

    // A negative count also puts the budget base out of range, and Postgres reports
    // whichever constraint it checks first.
    await expect(
      db.insert(deliveries).values({ ...target, attemptCount: -1 }),
    ).rejects.toMatchObject({
      cause: {
        constraint: expect.stringMatching(
          /^deliveries_(attempt_count_not_negative|attempt_budget_base_in_range)$/,
        ) as string,
      },
    });
  });
});

describe('delivery attempts', () => {
  async function createDelivery() {
    return one(
      await db
        .insert(deliveries)
        .values(await createDeliveryTarget())
        .returning(),
    ).id;
  }

  it('start with no outcome', async () => {
    const deliveryId = await createDelivery();

    const attempt = one(
      await db.insert(deliveryAttempts).values({ deliveryId, attemptNumber: 1 }).returning(),
    );

    expect(attempt).toMatchObject({ outcome: null, finishedAt: null });
  });

  it('are unique per delivery and attempt number', async () => {
    const deliveryId = await createDelivery();
    await db.insert(deliveryAttempts).values({ deliveryId, attemptNumber: 1 });

    await expect(
      db.insert(deliveryAttempts).values({ deliveryId, attemptNumber: 1 }),
    ).rejects.toMatchObject(violates('delivery_attempts_delivery_id_attempt_number_unique'));
  });

  it.each([
    ['an outcome without a finish time', { outcome: 'success' as const }],
    ['a finish time without an outcome', { finishedAt: new Date() }],
  ])('cannot have %s', async (_name, values) => {
    const deliveryId = await createDelivery();

    await expect(
      db.insert(deliveryAttempts).values({ deliveryId, attemptNumber: 1, ...values }),
    ).rejects.toMatchObject(violates('delivery_attempts_outcome_matches_finished_at'));
  });

  it('limit the response snippet', async () => {
    const deliveryId = await createDelivery();

    await expect(
      db
        .insert(deliveryAttempts)
        .values({ deliveryId, attemptNumber: 1, responseSnippet: 'a'.repeat(2049) }),
    ).rejects.toMatchObject(violates('delivery_attempts_response_snippet_length'));
  });

  it('are numbered from 1', async () => {
    const deliveryId = await createDelivery();

    await expect(
      db.insert(deliveryAttempts).values({ deliveryId, attemptNumber: 0 }),
    ).rejects.toMatchObject(violates('delivery_attempts_attempt_number_positive'));
  });
});

describe('dead and replayed deliveries', () => {
  it.each([
    [
      'be dead without a time of death',
      { status: 'dead' as const, nextAttemptAt: null },
      'deliveries_dead_at_matches_status',
    ],
    [
      'have a time of death while pending',
      { deadAt: new Date(), deadReason: 'expired' as const },
      'deliveries_dead_at_matches_status',
    ],
    [
      'be dead without a reason',
      { status: 'dead' as const, deadAt: new Date() },
      'deliveries_dead_reason_matches_dead_at',
    ],
    [
      'start a budget after its last attempt',
      { attemptCount: 1, attemptBudgetBase: 2 },
      'deliveries_attempt_budget_base_in_range',
    ],
    ['have a negative replay count', { replayCount: -1 }, 'deliveries_replay_count_not_negative'],
  ])('cannot %s', async (_name, values, constraint) => {
    const target = await createDeliveryTarget();

    await expect(db.insert(deliveries).values({ ...target, ...values })).rejects.toMatchObject(
      violates(constraint),
    );
  });
});
