import type { IncomingHttpHeaders } from 'node:http';
import { type Database, deliveries, events, routes, sources } from '@hookline/db';
import { decryptSecret } from '@hookline/shared/secrets';
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { CONFIG, type Config } from '../config.js';
import { DATABASE } from '../database.module.js';
import { DeliveryQueueService } from '../queue.module.js';
import { hashIngestToken } from '../sources/ingest-token.js';
import { type ProviderEvent, providers } from './provider-event.js';

const UNSTORED_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie']);

@Injectable()
export class IngestService {
  private readonly logger = new Logger(IngestService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
    private readonly deliveryQueue: DeliveryQueueService,
  ) {}

  async receive(token: string, rawBody: Buffer, headers: IncomingHttpHeaders) {
    const [source] = await this.db
      .select()
      .from(sources)
      .where(eq(sources.ingestTokenHash, hashIngestToken(token)));
    if (!source) throw new NotFoundException();

    if (source.signingSecretEncrypted === null) {
      this.reject(source.id, 'no_signing_secret');
    }
    const secret = decryptSecret(source.signingSecretEncrypted, this.config.secretEncryptionKey, {
      table: 'sources',
      column: 'signing_secret_encrypted',
      rowId: source.id,
    });

    const provider = providers[source.provider];
    const signature = provider.verify(rawBody, headers, secret);
    if (!signature.valid) this.reject(source.id, signature.reason);

    const event = provider.identify(rawBody, headers);
    if (!event) throw new BadRequestException('Missing or invalid event ID or type');

    const created = await this.store(source, event, rawBody, headers);
    if (created) await this.enqueue(created);
    return { received: true, duplicate: !created };
  }

  /**
   * Stores the event and its deliveries in one transaction, so that an event never
   * exists without them. Returns the new delivery IDs, or undefined for a duplicate,
   * which changes nothing.
   */
  private async store(
    { id: sourceId, workspaceId }: { id: string; workspaceId: string },
    event: ProviderEvent,
    rawBody: Buffer,
    headers: IncomingHttpHeaders,
  ): Promise<string[] | undefined> {
    return this.db.transaction(
      async (tx) => {
        // A concurrent duplicate waits here for the first transaction. It inserts
        // nothing if that one commits, and takes over if it rolls back.
        const [inserted] = await tx
          .insert(events)
          .values({ workspaceId, sourceId, ...event, rawBody, headers: storableHeaders(headers) })
          .onConflictDoNothing({ target: [events.sourceId, events.providerEventId] })
          .returning({ id: events.id });
        if (!inserted) return undefined;

        const matching = await tx
          .select({ destinationId: routes.destinationId })
          .from(routes)
          .where(eq(routes.sourceId, sourceId));
        if (matching.length === 0) return [];
        // status and next_attempt_at default to pending and now().
        const created = await tx
          .insert(deliveries)
          .values(
            matching.map(({ destinationId }) => ({
              workspaceId,
              eventId: inserted.id,
              destinationId,
            })),
          )
          .returning({ id: deliveries.id });
        return created.map((delivery) => delivery.id);
      },
      // The duplicate handling above relies on this level.
      { isolationLevel: 'read committed' },
    );
  }

  /**
   * After the commit, and best effort: each add gives up within 250 ms, and the
   * worker's sweeper finds whatever was not queued. Ingest never fails because of Redis.
   */
  private async enqueue(deliveryIds: string[]): Promise<void> {
    const results = await Promise.all(
      deliveryIds.map((deliveryId) =>
        this.deliveryQueue.queue.enqueue({ deliveryId, attemptCount: 0 }),
      ),
    );
    const missed = results.filter((queued) => !queued).length;
    if (missed > 0) {
      this.logger.warn(`Left ${String(missed)} deliveries for the sweeper to enqueue`);
    }
  }

  /** The caller learns only that it was refused. The reason goes to the log. */
  private reject(sourceId: string, reason: string): never {
    this.logger.warn(`Rejected a request for source ${sourceId}: ${reason}`);
    throw new UnauthorizedException();
  }
}

function storableHeaders(headers: IncomingHttpHeaders): Record<string, string | string[]> {
  return Object.fromEntries(
    Object.entries(headers).filter(
      (entry): entry is [string, string | string[]] =>
        entry[1] !== undefined && !UNSTORED_HEADERS.has(entry[0]),
    ),
  );
}
