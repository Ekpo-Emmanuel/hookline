import { type Database, insertWithinQuota, QUOTAS, sources } from '@hookline/db';
import { encryptSecret } from '@hookline/shared/secrets';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { CONFIG, type Config } from '../config.js';
import { DATABASE } from '../database.module.js';
import { refuseOverQuota } from '../quota.js';
import { newRowId, single } from '../row-id.js';
import { hashIngestToken, newIngestToken } from './ingest-token.js';

type SourceRow = typeof sources.$inferSelect;

/** Listed explicitly, so that no secret or token hash can leak into a response. */
const view = (row: SourceRow) => ({
  id: row.id,
  name: row.name,
  provider: row.provider,
  hasSigningSecret: row.signingSecretEncrypted !== null,
  createdAt: row.createdAt,
});

@Injectable()
export class SourcesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async create(
    workspaceId: string,
    input: {
      name: string;
      provider: SourceRow['provider'];
      signingSecret?: string | undefined;
    },
  ) {
    const id = await newRowId(this.db);
    const token = newIngestToken();
    const values = {
      id,
      workspaceId,
      name: input.name,
      provider: input.provider,
      ingestTokenHash: hashIngestToken(token),
      signingSecretEncrypted:
        input.signingSecret === undefined ? null : this.encrypt(id, input.signingSecret),
    };
    const rows = await refuseOverQuota(
      insertWithinQuota(this.db, workspaceId, {
        what: 'sources',
        limit: QUOTAS.sources,
        count: (tx) => tx.$count(sources, eq(sources.workspaceId, workspaceId)),
        insert: (tx) => tx.insert(sources).values(values).returning(),
      }),
    );

    // The only time the URL exists: just the token's hash is stored.
    return { ...view(single(rows)), ingestUrl: `${this.config.publicBaseUrl}/i/${token}` };
  }

  async list(workspaceId: string) {
    const rows = await this.db
      .select()
      .from(sources)
      .where(eq(sources.workspaceId, workspaceId))
      .orderBy(asc(sources.id));
    return rows.map(view);
  }

  async setSigningSecret(
    workspaceId: string,
    sourceId: string,
    signingSecret: string,
  ): Promise<void> {
    const [source] = await this.db
      .select({ id: sources.id })
      .from(sources)
      .where(and(eq(sources.id, sourceId), eq(sources.workspaceId, workspaceId)));
    if (!source) throw new NotFoundException('Source not found');

    // Encrypt for the ID as stored. The one in the request may differ in letter case.
    await this.db
      .update(sources)
      .set({ signingSecretEncrypted: this.encrypt(source.id, signingSecret) })
      .where(and(eq(sources.id, source.id), eq(sources.workspaceId, workspaceId)));
  }

  private encrypt(rowId: string, secret: string): string {
    return encryptSecret(secret, this.config.secretEncryptionKey, {
      table: 'sources',
      column: 'signing_secret_encrypted',
      rowId,
    });
  }
}
