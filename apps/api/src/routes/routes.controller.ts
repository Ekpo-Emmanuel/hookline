import { Body, Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ManagementGuard } from '../management.guard.js';
import { parseInput, uuid } from '../validation.js';
import { WorkspaceId } from '../workspace.js';
import { RoutesService } from './routes.service.js';

const createRoute = z.strictObject({ sourceId: uuid, destinationId: uuid });

@Controller('routes')
@UseGuards(ManagementGuard)
export class RoutesController {
  constructor(private readonly routesService: RoutesService) {}

  @Post()
  create(@WorkspaceId() workspaceId: string, @Body() body: unknown) {
    return this.routesService.create(workspaceId, parseInput(createRoute, body));
  }

  @Get()
  list(@WorkspaceId() workspaceId: string) {
    return this.routesService.list(workspaceId);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@WorkspaceId() workspaceId: string, @Param('id') id: string): Promise<void> {
    await this.routesService.remove(workspaceId, parseInput(uuid, id));
  }
}
