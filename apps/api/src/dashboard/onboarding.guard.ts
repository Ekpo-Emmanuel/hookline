import { verifyDashboardToken } from '@hookline/shared/dashboard-token';
import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { bearer } from '../management.guard.js';
import { CONFIG, type Config } from '../config.js';

export type OnboardingRequest = Request & { userId?: string };

/**
 * Accepts only the dashboard's onboarding token, which names a user and no workspace.
 * An API key is not a user, so it is refused here.
 */
@Injectable()
export class OnboardingGuard implements CanActivate {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<OnboardingRequest>();
    const key = this.config.dashboardTokenPublicKey;
    const credential = bearer(request);
    const claims =
      key && credential ? await verifyDashboardToken(key, 'onboarding', credential) : undefined;
    if (!claims) throw new UnauthorizedException();
    request.userId = claims.userId;
    return true;
  }
}
