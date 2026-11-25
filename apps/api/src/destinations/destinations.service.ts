import { randomBytes } from 'node:crypto';
import { type Database, DEFAULT_WORKSPACE_ID, destinations } from '@hookline/db';
import { encryptSecret } from '@hookline/shared/secrets';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { CONFIG, type Config } from '../config.js';
import { DATABASE } from '../database.module.js';
import { newRowId, single } from '../row-id.js';
import { destinationUrlProblem } from './destination-url.js';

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

  async create(input: { name: string; url: string }) {
    const problem = destinationUrlProblem(input.url, {
      allowHttp: this.config.allowHttpDestinations,
    });
    if (problem) throw new BadRequestException([`url: ${problem}`]);

    const id = await newRowId(this.db);
    const signingSecret = `hlsec_${randomBytes(32).toString('base64url')}`;
    const rows = await this.db
      .insert(destinations)
      .values({
        id,
        workspaceId: DEFAULT_WORKSPACE_ID,
        name: input.name,
        // Stored in the normalized form that was validated.
        url: new URL(input.url).href,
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

  async list() {
    const rows = await this.db
      .select()
      .from(destinations)
      .where(eq(destinations.workspaceId, DEFAULT_WORKSPACE_ID))
      .orderBy(asc(destinations.id));
    return rows.map(view);
  }
}
