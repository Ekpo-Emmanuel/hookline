import { sql } from 'drizzle-orm';
import { check, pgTable, primaryKey, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { createdAt } from './columns.js';
import { workspaces } from './workspaces.js';

/**
 * Who may act in a workspace. For now each user has one workspace and each workspace
 * one owner. The table's shape leaves room for more roles and members.
 */
export const workspaceMembers = pgTable(
  'workspace_members',
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text({ enum: ['owner'] }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ name: 'workspace_members_pkey', columns: [table.workspaceId, table.userId] }),
    unique('workspace_members_user_id_unique').on(table.userId),
    uniqueIndex('workspace_members_one_owner_index')
      .on(table.workspaceId)
      .where(sql`${table.role} = 'owner'`),
    check('workspace_members_role_known', sql`${table.role} = 'owner'`),
  ],
);
