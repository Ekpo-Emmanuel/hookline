import { sourceProvider } from '@hookline/db';
import { Body, Controller, Get, HttpCode, Param, Post, Put, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AdminGuard } from '../admin.guard.js';
import { nameField, parseInput, secretField, uuid } from '../validation.js';
import { SourcesService } from './sources.service.js';

const createSource = z.strictObject({
  name: nameField,
  provider: z.enum(sourceProvider.enumValues),
  signingSecret: secretField.optional(),
});

const setSigningSecret = z.strictObject({ signingSecret: secretField });

@Controller('sources')
@UseGuards(AdminGuard)
export class SourcesController {
  constructor(private readonly sourcesService: SourcesService) {}

  @Post()
  create(@Body() body: unknown) {
    return this.sourcesService.create(parseInput(createSource, body));
  }

  @Get()
  list() {
    return this.sourcesService.list();
  }

  @Put(':id/signing-secret')
  @HttpCode(204)
  async setSigningSecret(@Param('id') id: string, @Body() body: unknown): Promise<void> {
    const { signingSecret } = parseInput(setSigningSecret, body);
    await this.sourcesService.setSigningSecret(parseInput(uuid, id), signingSecret);
  }
}
