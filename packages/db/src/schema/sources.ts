import { pgEnum, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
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
    /**
     * Ciphertext only. Null until set, because Stripe issues its secret only after the
     * ingest URL is registered. Ingest rejects every request while it is null.
     */
    signingSecretEncrypted: text(),
    createdAt: createdAt(),
  },
  (table) => [
    // The target of a composite foreign key on routes. Also serves workspace lookups.
    unique('sources_workspace_id_id_unique').on(table.workspaceId, table.id),
  ],
);
