import { pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAt, primaryId } from './columns.js';
import { workspaces } from './workspaces.js';

export const destinations = pgTable(
  'destinations',
  {
    id: primaryId(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    name: text().notNull(),
    /** User-supplied. Must pass SSRF checks before anything is sent to it. */
    url: text().notNull(),
    /** Ciphertext only. */
    signingSecretEncrypted: text().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    // The target of a composite foreign key on routes. Also serves workspace lookups.
    unique('destinations_workspace_id_id_unique').on(table.workspaceId, table.id),
  ],
);
