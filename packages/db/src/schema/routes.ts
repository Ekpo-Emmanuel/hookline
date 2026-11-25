import { foreignKey, index, pgTable, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAt, primaryId } from './columns.js';
import { destinations } from './destinations.js';
import { sources } from './sources.js';

export const routes = pgTable(
  'routes',
  {
    id: primaryId(),
    workspaceId: uuid().notNull(),
    sourceId: uuid().notNull(),
    destinationId: uuid().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    // Both foreign keys include workspace_id, so a route cannot link rows that belong
    // to different workspaces.
    foreignKey({
      name: 'routes_source_same_workspace_fk',
      columns: [table.workspaceId, table.sourceId],
      foreignColumns: [sources.workspaceId, sources.id],
    }),
    foreignKey({
      name: 'routes_destination_same_workspace_fk',
      columns: [table.workspaceId, table.destinationId],
      foreignColumns: [destinations.workspaceId, destinations.id],
    }),
    // Also the lookup that ingest uses to fan out an event.
    unique('routes_source_id_destination_id_unique').on(table.sourceId, table.destinationId),
    index().on(table.destinationId),
  ],
);
