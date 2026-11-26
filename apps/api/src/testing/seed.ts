/** Rows with exact, chosen values, for tests of the read and replay APIs. */
import { randomInt, randomUUID } from 'node:crypto';
import { type Database, DEFAULT_WORKSPACE_ID } from '@hookline/db';
import { sql } from 'drizzle-orm';

async function insertReturningId(db: Database, statement: ReturnType<typeof sql>): Promise<string> {
  const { rows } = await db.execute<{ id: string }>(statement);
  const [row] = rows;
  if (!row) throw new Error('Expected a row');
  return row.id;
}

export const createWorkspace = (db: Database) =>
  insertReturningId(db, sql`INSERT INTO workspaces (name) VALUES ('other') RETURNING id`);

/** A user as signing in with GitHub leaves them. The GitHub ID is made up. */
export async function createUser(db: Database, githubId = String(randomInt(1, 2 ** 40))) {
  const userId = await insertReturningId(
    db,
    sql`INSERT INTO auth.users (name, email) VALUES ('u', ${`${randomUUID()}@example.test`})
        RETURNING id`,
  );
  await db.execute(
    sql`INSERT INTO auth.accounts (user_id, provider_id, account_id)
        VALUES (${userId}, 'github', ${githubId})`,
  );
  return userId;
}

export const addMember = (db: Database, workspaceId: string, userId: string) =>
  db.execute(
    sql`INSERT INTO workspace_members (workspace_id, user_id, role)
        VALUES (${workspaceId}, ${userId}, 'owner')`,
  );

export const createSource = (db: Database, workspaceId = DEFAULT_WORKSPACE_ID) =>
  insertReturningId(
    db,
    sql`INSERT INTO sources (workspace_id, name, provider, ingest_token_hash)
        VALUES (${workspaceId}, 's', 'stripe', ${randomUUID()}) RETURNING id`,
  );

export const createDestination = (db: Database, workspaceId = DEFAULT_WORKSPACE_ID) =>
  insertReturningId(
    db,
    sql`INSERT INTO destinations (workspace_id, name, url, signing_secret_encrypted)
        VALUES (${workspaceId}, 'd', 'https://example.com/hook', 'not-used') RETURNING id`,
  );

export interface SeedDelivery {
  sourceId: string;
  destinationId: string;
  eventType?: string;
  status?: 'pending' | 'delivered' | 'dead';
  /** A Postgres timestamp, which may carry microseconds. */
  createdAt?: string;
  deadAt?: string;
  attemptCount?: number;
  eventId?: string;
}

export const createEvent = (
  db: Database,
  {
    sourceId,
    eventType = 'invoice.paid',
    receivedAt = new Date().toISOString(),
  }: { sourceId: string; eventType?: string; receivedAt?: string },
) =>
  insertReturningId(
    db,
    sql`INSERT INTO events (workspace_id, source_id, provider_event_id, event_type, raw_body,
                            headers, received_at)
        SELECT workspace_id, id, ${randomUUID()}, ${eventType}, '\\x7b00ff7d'::bytea,
               '{"x-test":"yes"}', ${receivedAt}::timestamptz
        FROM sources WHERE id = ${sourceId} RETURNING id`,
  );

export async function createDelivery(db: Database, options: SeedDelivery) {
  const {
    sourceId,
    destinationId,
    eventType,
    status = 'pending',
    createdAt = new Date().toISOString(),
    attemptCount = 0,
  } = options;
  const eventId =
    options.eventId ??
    (await createEvent(db, {
      sourceId,
      ...(eventType === undefined ? {} : { eventType }),
      receivedAt: createdAt,
    }));
  const deadAt = status === 'dead' ? (options.deadAt ?? createdAt) : null;

  return insertReturningId(
    db,
    sql`INSERT INTO deliveries (workspace_id, event_id, destination_id, status, attempt_count,
                                created_at, next_attempt_at, delivered_at, dead_at, dead_reason)
        SELECT workspace_id, id, ${destinationId}, ${status}::delivery_status,
               ${attemptCount}::int, ${createdAt}::timestamptz,
               ${status === 'pending' ? createdAt : null}::timestamptz,
               ${status === 'delivered' ? createdAt : null}::timestamptz, ${deadAt}::timestamptz,
               ${deadAt === null ? null : 'attempts_exhausted'}::dead_reason
        FROM events WHERE id = ${eventId} RETURNING id`,
  );
}
