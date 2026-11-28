import { apiKeys, type Database, insertApiKey, users } from '@hookline/db';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { DATABASE } from '../database.module.js';
import { refuseOverQuota } from '../quota.js';
import { single } from '../row-id.js';

/** Listed explicitly, so that the key's hash cannot leak into a response. */
const columns = {
  id: apiKeys.id,
  name: apiKeys.name,
  displayPrefix: apiKeys.displayPrefix,
  /** The creator's name. Null for a key made by the local command. */
  createdByName: users.name,
  createdAt: apiKeys.createdAt,
  lastUsedAt: apiKeys.lastUsedAt,
  revokedAt: apiKeys.revokedAt,
};

@Injectable()
export class ApiKeysService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async create(workspaceId: string, userId: string, name: string) {
    const { key, row } = await refuseOverQuota(
      insertApiKey(this.db, { workspaceId, name, createdBy: userId }),
    );
    // The only time the key is returned.
    return { ...(await this.get(workspaceId, row.id)), key };
  }

  async list(workspaceId: string) {
    return this.select().where(eq(apiKeys.workspaceId, workspaceId)).orderBy(desc(apiKeys.id));
  }

  /** Takes effect on the key's next request. Safe to repeat: the first time stays. */
  async revoke(workspaceId: string, apiKeyId: string) {
    const [revoked] = await this.db
      .update(apiKeys)
      .set({ revokedAt: sql`coalesce(${apiKeys.revokedAt}, now())` })
      .where(and(eq(apiKeys.id, apiKeyId), eq(apiKeys.workspaceId, workspaceId)))
      .returning({ id: apiKeys.id });
    if (!revoked) throw new NotFoundException('API key not found');
    return this.get(workspaceId, revoked.id);
  }

  private async get(workspaceId: string, apiKeyId: string) {
    return single(
      await this.select().where(
        and(eq(apiKeys.id, apiKeyId), eq(apiKeys.workspaceId, workspaceId)),
      ),
    );
  }

  private select() {
    return this.db.select(columns).from(apiKeys).leftJoin(users, eq(users.id, apiKeys.createdBy));
  }
}
