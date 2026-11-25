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
import { hashIngestToken } from '../sources/ingest-token.js';
import { type ProviderEvent, providers } from './provider-event.js';

const UNSTORED_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie']);

@Injectable()
export class IngestService {
  private readonly logger = new Logger(IngestService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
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

    const stored = await this.store(source.id, event, rawBody, headers);
    return { received: true, duplicate: !stored };
  }

  /**
   * Stores the event and its deliveries in one transaction, so that an event never
   * exists without them. Returns false for a duplicate, which changes nothing.
   */
  private async store(
    sourceId: string,
    event: ProviderEvent,
    rawBody: Buffer,
    headers: IncomingHttpHeaders,
  ): Promise<boolean> {
    return this.db.transaction(
      async (tx) => {
        // A concurrent duplicate waits here for the first transaction. It inserts
        // nothing if that one commits, and takes over if it rolls back.
        const [inserted] = await tx
          .insert(events)
          .values({ sourceId, ...event, rawBody, headers: storableHeaders(headers) })
          .onConflictDoNothing({ target: [events.sourceId, events.providerEventId] })
          .returning({ id: events.id });
        if (!inserted) return false;

        const matching = await tx
          .select({ destinationId: routes.destinationId })
          .from(routes)
          .where(eq(routes.sourceId, sourceId));
        if (matching.length > 0) {
          // status and next_attempt_at default to pending and now().
          await tx
            .insert(deliveries)
            .values(matching.map(({ destinationId }) => ({ eventId: inserted.id, destinationId })));
        }
        return true;
      },
      // The duplicate handling above relies on this level.
      { isolationLevel: 'read committed' },
    );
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
