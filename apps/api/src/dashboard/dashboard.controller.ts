import { Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { type OnboardingRequest, OnboardingGuard } from './onboarding.guard.js';
import { WorkspacesService } from './workspaces.service.js';

@Controller('dashboard')
@UseGuards(OnboardingGuard)
export class DashboardController {
  constructor(private readonly workspacesService: WorkspacesService) {}

  /** The signed-in user's workspace, made on first use. It takes no input. */
  @Post('workspace')
  @HttpCode(200)
  async workspace(@Req() request: OnboardingRequest) {
    if (!request.userId) throw new Error('No user: is the route missing OnboardingGuard?');
    return { workspaceId: await this.workspacesService.ensure(request.userId) };
  }
}
