/**
 * Making and hashing API keys. The API, the local command and the tests all use this,
 * so that there is one format.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Database } from './client.js';
import { apiKeys } from './schema/api-keys.js';

export const API_KEY_PREFIX = 'hlk_';
export const API_KEY_DISPLAY_LENGTH = 12;

// A fast hash without salt is enough: the key has 256 bits of randomness.
export const hashApiKey = (key: string) => createHash('sha256').update(key).digest('hex');

/** Stores a new key. The returned `key` is the only copy there will ever be. */
export async function insertApiKey(
  db: Database,
  input: { workspaceId: string; name: string; createdBy: string | null },
) {
  const key = `${API_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
  const [row] = await db
    .insert(apiKeys)
    .values({
      ...input,
      displayPrefix: key.slice(0, API_KEY_DISPLAY_LENGTH),
      keyHash: hashApiKey(key),
    })
    .returning();
  if (!row) throw new Error('The API key was not created');
  return { key, row };
}
