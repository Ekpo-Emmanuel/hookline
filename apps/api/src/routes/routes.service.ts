import { type Database, DEFAULT_WORKSPACE_ID, routes } from '@hookline/db';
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

  async create(input: { sourceId: string; destinationId: string }) {
    try {
      const rows = await this.db
        .insert(routes)
        .values({ ...input, workspaceId: DEFAULT_WORKSPACE_ID })
        .returning();
      return view(single(rows));
    } catch (error) {
      throw translate(error);
    }
  }

  async list() {
    const rows = await this.db
      .select()
      .from(routes)
      .where(eq(routes.workspaceId, DEFAULT_WORKSPACE_ID))
      .orderBy(asc(routes.id));
    return rows.map(view);
  }

  /** Stops fan-out to the destination. Existing deliveries are not touched. */
  async remove(routeId: string): Promise<void> {
    const removed = await this.db
      .delete(routes)
      .where(and(eq(routes.id, routeId), eq(routes.workspaceId, DEFAULT_WORKSPACE_ID)))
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
