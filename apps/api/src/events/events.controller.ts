import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ManagementGuard } from '../management.guard.js';
import { filterFields } from '../deliveries/delivery-filter.js';
import { limitField } from '../pagination.js';
import { parseInput, uuid } from '../validation.js';
import { WorkspaceId } from '../workspace.js';
import { EventsService } from './events.service.js';

const { sourceId, eventType, from, to } = filterFields;

const listQuery = z.strictObject({
  sourceId,
  eventType,
  /** On the time the event was received. */
  from,
  to,
  limit: limitField,
  cursor: z.string().max(500).optional(),
});

@Controller('events')
@UseGuards(ManagementGuard)
export class EventsController {
  constructor(private readonly eventsService: EventsService) {}

  @Get()
  list(@WorkspaceId() workspaceId: string, @Query() query: unknown) {
    return this.eventsService.list(workspaceId, parseInput(listQuery, query));
  }

  @Get(':id')
  get(@WorkspaceId() workspaceId: string, @Param('id') id: string) {
    return this.eventsService.get(workspaceId, parseInput(uuid, id));
  }
}
