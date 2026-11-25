import { pgTable, text } from 'drizzle-orm/pg-core';
import { createdAt, primaryId } from './columns.js';

export const workspaces = pgTable('workspaces', {
  id: primaryId(),
  name: text().notNull(),
  createdAt: createdAt(),
});
