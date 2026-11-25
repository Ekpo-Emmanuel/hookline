import { randomBytes } from 'node:crypto';
import { type Database, destinations } from '@hookline/db';
import { checkDestinationUrl } from '@hookline/shared/destinations';
import { encryptSecret } from '@hookline/shared/secrets';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { CONFIG, type Config } from '../config.js';
import { DATABASE } from '../database.module.js';
import { newRowId, single } from '../row-id.js';

const view = (row: typeof destinations.$inferSelect) => ({
  id: row.id,
  name: row.name,
  url: row.url,
  createdAt: row.createdAt,
});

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
    const rows = await this.db
      .insert(destinations)
      .values({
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
      })
      .returning();

    // The only time the secret is returned.
    return { ...view(single(rows)), signingSecret };
  }

  async list(workspaceId: string) {
    const rows = await this.db
      .select()
      .from(destinations)
      .where(eq(destinations.workspaceId, workspaceId))
      .orderBy(asc(destinations.id));
    return rows.map(view);
  }
}
