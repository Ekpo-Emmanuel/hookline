import { Body, Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AdminGuard } from '../admin.guard.js';
import { parseInput, uuid } from '../validation.js';
import { RoutesService } from './routes.service.js';

const createRoute = z.strictObject({ sourceId: uuid, destinationId: uuid });

@Controller('routes')
@UseGuards(AdminGuard)
export class RoutesController {
  constructor(private readonly routesService: RoutesService) {}

  @Post()
  create(@Body() body: unknown) {
    return this.routesService.create(parseInput(createRoute, body));
  }

  @Get()
  list() {
    return this.routesService.list();
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id') id: string): Promise<void> {
    await this.routesService.remove(parseInput(uuid, id));
  }
}
