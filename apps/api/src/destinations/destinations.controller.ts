import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ManagementGuard } from '../management.guard.js';
import { nameField, parseInput, uuid } from '../validation.js';
import { WorkspaceId } from '../workspace.js';
import { DestinationsService } from './destinations.service.js';

const createDestination = z.strictObject({ name: nameField, url: z.string() });

@Controller('destinations')
@UseGuards(ManagementGuard)
export class DestinationsController {
  constructor(private readonly destinationsService: DestinationsService) {}

  @Post()
  create(@WorkspaceId() workspaceId: string, @Body() body: unknown) {
    return this.destinationsService.create(workspaceId, parseInput(createDestination, body));
  }

  @Post(':id/pause')
  @HttpCode(200)
  pause(@WorkspaceId() workspaceId: string, @Param('id') id: string) {
    return this.destinationsService.pause(workspaceId, parseInput(uuid, id));
  }

  @Post(':id/resume')
  @HttpCode(200)
  resume(@WorkspaceId() workspaceId: string, @Param('id') id: string) {
    return this.destinationsService.resume(workspaceId, parseInput(uuid, id));
  }

  @Get()
  list(@WorkspaceId() workspaceId: string) {
    return this.destinationsService.list(workspaceId);
  }
}
