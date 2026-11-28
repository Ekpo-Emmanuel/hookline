import { randomBytes } from 'node:crypto';
import {
  closedCircuit,
  type Database,
  destinationCircuits,
  destinations,
  insertWithinQuota,
  QUOTAS,
} from '@hookline/db';
import { checkDestinationUrl } from '@hookline/shared/destinations';
import { encryptSecret } from '@hookline/shared/secrets';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { CONFIG, type Config } from '../config.js';
import { DATABASE } from '../database.module.js';
import { refuseOverQuota } from '../quota.js';
import { newRowId, single } from '../row-id.js';

/** Listed explicitly, so that no secret can leak into a response. */
const columns = {
  id: destinations.id,
  name: destinations.name,
  url: destinations.url,
  createdAt: destinations.createdAt,
  circuit: {
    state: destinationCircuits.state,
    pausedAt: destinationCircuits.pausedAt,
    consecutiveFailures: destinationCircuits.consecutiveFailures,
    openedAt: destinationCircuits.openedAt,
    nextProbeAt: destinationCircuits.nextProbeAt,
  },
};

@Injectable()
export class DestinationsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async create(workspaceId: string, input: { name: string; url: string }) {
    const checked = checkDestinationUrl(input.url, this.config.targetPolicy);
    if (!checked.ok) throw new BadRequestException([`url: ${checked.problem}`]);

    const id = await newRowId(this.db);
    const signingSecret = `hlsec_${randomBytes(32).toString('base64url')}`;
    const values = {
      id,
      workspaceId,
      name: input.name,
      // Stored in the normalized form that was validated.
      url: checked.url.href,
      signingSecretEncrypted: encryptSecret(signingSecret, this.config.secretEncryptionKey, {
        table: 'destinations',
        column: 'signing_secret_encrypted',
        rowId: id,
      }),
    };
    await refuseOverQuota(
      insertWithinQuota(this.db, workspaceId, {
        what: 'destinations',
        limit: QUOTAS.destinations,
        count: (tx) => tx.$count(destinations, eq(destinations.workspaceId, workspaceId)),
        insert: (tx) => tx.insert(destinations).values(values),
      }),
    );

    // The only time the secret is returned.
    return { ...(await this.get(workspaceId, id)), signingSecret };
  }

  async list(workspaceId: string) {
    return this.select()
      .where(eq(destinations.workspaceId, workspaceId))
      .orderBy(asc(destinations.id));
  }

  async get(workspaceId: string, destinationId: string) {
    const rows = await this.select().where(
      and(eq(destinations.id, destinationId), eq(destinations.workspaceId, workspaceId)),
    );
    if (rows.length === 0) throw new NotFoundException('Destination not found');
    return single(rows);
  }

  /**
   * Stops new attempts. Attempts already out finish, ingest keeps creating deliveries,
   * and waiting uses no attempts. Pausing again changes nothing.
   */
  async pause(workspaceId: string, destinationId: string) {
    const { id } = await this.get(workspaceId, destinationId);
    await this.db
      .update(destinationCircuits)
      .set({ pausedAt: sql`coalesce(${destinationCircuits.pausedAt}, now())` })
      .where(eq(destinationCircuits.destinationId, id));
    return this.get(workspaceId, id);
  }

  /**
   * Lifts a pause and also closes the circuit: the operator says that the destination
   * is ready. Safe to repeat. The sweeper picks up what is waiting.
   *
   * Lifting a pause restarts the age limit of what is waiting. Without a pause to lift,
   * it does not, so repeating the call cannot postpone expiry.
   */
  async resume(workspaceId: string, destinationId: string) {
    const { id } = await this.get(workspaceId, destinationId);
    await this.db
      .update(destinationCircuits)
      .set({
        ...closedCircuit,
        pausedAt: null,
        // The right-hand side sees the row as it was before this update.
        resumedAt: sql`CASE WHEN ${destinationCircuits.pausedAt} IS NULL
          THEN ${destinationCircuits.resumedAt} ELSE now() END`,
      })
      .where(eq(destinationCircuits.destinationId, id));
    return this.get(workspaceId, id);
  }

  private select() {
    return this.db
      .select(columns)
      .from(destinations)
      .innerJoin(destinationCircuits, eq(destinationCircuits.destinationId, destinations.id));
  }
}
