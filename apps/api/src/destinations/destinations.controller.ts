import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AdminGuard } from '../admin.guard.js';
import { nameField, parseInput } from '../validation.js';
import { WorkspaceId } from '../workspace.js';
import { DestinationsService } from './destinations.service.js';

const createDestination = z.strictObject({ name: nameField, url: z.string() });

@Controller('destinations')
@UseGuards(AdminGuard)
export class DestinationsController {
  constructor(private readonly destinationsService: DestinationsService) {}

  @Post()
  create(@WorkspaceId() workspaceId: string, @Body() body: unknown) {
    return this.destinationsService.create(workspaceId, parseInput(createDestination, body));
  }

  @Get()
  list(@WorkspaceId() workspaceId: string) {
    return this.destinationsService.list(workspaceId);
  }
}
