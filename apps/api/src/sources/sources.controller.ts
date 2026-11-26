import { sourceProvider } from '@hookline/db';
import { Body, Controller, Get, HttpCode, Param, Post, Put, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ManagementGuard } from '../management.guard.js';
import { nameField, parseInput, secretField, uuid } from '../validation.js';
import { WorkspaceId } from '../workspace.js';
import { SourcesService } from './sources.service.js';

const createSource = z.strictObject({
  name: nameField,
  provider: z.enum(sourceProvider.enumValues),
  signingSecret: secretField.optional(),
});

const setSigningSecret = z.strictObject({ signingSecret: secretField });

@Controller('sources')
@UseGuards(ManagementGuard)
export class SourcesController {
  constructor(private readonly sourcesService: SourcesService) {}

  @Post()
  create(@WorkspaceId() workspaceId: string, @Body() body: unknown) {
    return this.sourcesService.create(workspaceId, parseInput(createSource, body));
  }

  @Get()
  list(@WorkspaceId() workspaceId: string) {
    return this.sourcesService.list(workspaceId);
  }

  @Put(':id/signing-secret')
  @HttpCode(204)
  async setSigningSecret(
    @WorkspaceId() workspaceId: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<void> {
    const { signingSecret } = parseInput(setSigningSecret, body);
    await this.sourcesService.setSigningSecret(workspaceId, parseInput(uuid, id), signingSecret);
  }
}
