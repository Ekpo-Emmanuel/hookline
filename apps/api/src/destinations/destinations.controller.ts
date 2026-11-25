import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AdminGuard } from '../admin.guard.js';
import { nameField, parseInput } from '../validation.js';
import { DestinationsService } from './destinations.service.js';

const createDestination = z.strictObject({ name: nameField, url: z.string() });

@Controller('destinations')
@UseGuards(AdminGuard)
export class DestinationsController {
  constructor(private readonly destinationsService: DestinationsService) {}

  @Post()
  create(@Body() body: unknown) {
    return this.destinationsService.create(parseInput(createDestination, body));
  }

  @Get()
  list() {
    return this.destinationsService.list();
  }
}
