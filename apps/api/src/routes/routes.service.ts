import { type Database, destinations, routes, sources } from '@hookline/db';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { DATABASE } from '../database.module.js';
import { single } from '../row-id.js';

const view = (row: typeof routes.$inferSelect) => ({
  id: row.id,
  sourceId: row.sourceId,
  destinationId: row.destinationId,
  createdAt: row.createdAt,
});

@Injectable()
export class RoutesService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async create(workspaceId: string, input: { sourceId: string; destinationId: string }) {
    // Before the insert: Postgres checks that a route is unique before it checks the
    // foreign keys, so for two rows of another workspace it would answer that their
    // route exists. The foreign keys still guard the insert itself.
    await this.requireOwn(sources, workspaceId, input.sourceId, 'Source');
    await this.requireOwn(destinations, workspaceId, input.destinationId, 'Destination');
    try {
      const rows = await this.db
        .insert(routes)
        .values({ ...input, workspaceId })
        .returning();
      return view(single(rows));
    } catch (error) {
      throw translate(error);
    }
  }

  private async requireOwn(
    table: typeof sources | typeof destinations,
    workspaceId: string,
    id: string,
    name: string,
  ): Promise<void> {
    const found = await this.db
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.id, id), eq(table.workspaceId, workspaceId)));
    if (found.length === 0) throw new NotFoundException(`${name} not found`);
  }

  async list(workspaceId: string) {
    const rows = await this.db
      .select()
      .from(routes)
      .where(eq(routes.workspaceId, workspaceId))
      .orderBy(asc(routes.id));
    return rows.map(view);
  }

  /** Stops fan-out to the destination. Existing deliveries are not touched. */
  async remove(workspaceId: string, routeId: string): Promise<void> {
    const removed = await this.db
      .delete(routes)
      .where(and(eq(routes.id, routeId), eq(routes.workspaceId, workspaceId)))
      .returning({ id: routes.id });
    if (removed.length === 0) throw new NotFoundException('Route not found');
  }
}

/** The database decides what is allowed. This only turns its answer into a status. */
function translate(error: unknown): unknown {
  switch (constraintOf(error)) {
    case 'routes_source_same_workspace_fk':
      return new NotFoundException('Source not found');
    case 'routes_destination_same_workspace_fk':
      return new NotFoundException('Destination not found');
    case 'routes_source_id_destination_id_unique':
      return new ConflictException('This route already exists');
    default:
      return error;
  }
}

function constraintOf(error: unknown): unknown {
  const cause = error instanceof Error ? error.cause : undefined;
  return typeof cause === 'object' && cause !== null && 'constraint' in cause
    ? cause.constraint
    : undefined;
}
