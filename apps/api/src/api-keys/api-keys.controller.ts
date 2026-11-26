import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ManagementGuard, SignedInUserGuard } from '../management.guard.js';
import { nameField, parseInput, uuid } from '../validation.js';
import { UserId, WorkspaceId } from '../workspace.js';
import { ApiKeysService } from './api-keys.service.js';

const createApiKey = z.strictObject({ name: nameField });

@Controller('api-keys')
@UseGuards(ManagementGuard)
export class ApiKeysController {
  constructor(private readonly apiKeysService: ApiKeysService) {}

  /** Not for API keys: a leaked key could make others that outlive its revocation. */
  @Post()
  @UseGuards(SignedInUserGuard)
  create(@WorkspaceId() workspaceId: string, @UserId() userId: string, @Body() body: unknown) {
    return this.apiKeysService.create(workspaceId, userId, parseInput(createApiKey, body).name);
  }

  @Get()
  list(@WorkspaceId() workspaceId: string) {
    return this.apiKeysService.list(workspaceId);
  }

  @Post(':id/revoke')
  @HttpCode(200)
  @UseGuards(SignedInUserGuard)
  revoke(@WorkspaceId() workspaceId: string, @Param('id') id: string) {
    return this.apiKeysService.revoke(workspaceId, parseInput(uuid, id));
  }
}
