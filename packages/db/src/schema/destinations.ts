import { index, pgTable, text, uuid } from 'drizzle-orm/pg-core';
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
  (table) => [index().on(table.workspaceId)],
);
