import { sql } from 'drizzle-orm';
import { check, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { createdAt, primaryId, timestamptz } from './columns.js';
import { workspaces } from './workspaces.js';

/**
 * Keys for programs that call the management API. A key acts in one workspace. It has
 * no expiry and no scopes. A revoked key keeps its row.
 */
export const apiKeys = pgTable(
  'api_keys',
  {
    id: primaryId(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    name: text().notNull(),
    /** The first 12 characters of the key, to tell keys apart. */
    displayPrefix: text().notNull(),
    /** SHA-256 of the key, in hex. The key itself is never stored. */
    keyHash: text().notNull().unique('api_keys_key_hash_unique'),
    /** The user who made it. Null for one made by the local command. */
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    /** Written at most once a minute, so it can be up to a minute behind. */
    lastUsedAt: timestamptz(),
    revokedAt: timestamptz(),
  },
  (table) => [
    check('api_keys_display_prefix_length', sql`length(${table.displayPrefix}) = 12`),
    check('api_keys_key_hash_is_sha256', sql`${table.keyHash} ~ '^[0-9a-f]{64}$'`),
  ],
);
