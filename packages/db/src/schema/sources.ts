import { index, pgEnum, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, primaryId } from './columns.js';
import { workspaces } from './workspaces.js';

export const sourceProvider = pgEnum('source_provider', ['stripe', 'github']);

export const sources = pgTable(
  'sources',
  {
    id: primaryId(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    name: text().notNull(),
    provider: sourceProvider().notNull(),
    /** Hash of the token in POST /i/:token. The token itself is never stored. */
    ingestTokenHash: text().notNull().unique('sources_ingest_token_hash_unique'),
    /** Ciphertext only. Encryption arrives in Phase 1, before the first write. */
    signingSecretEncrypted: text().notNull(),
    createdAt: createdAt(),
  },
  (table) => [index().on(table.workspaceId)],
);
