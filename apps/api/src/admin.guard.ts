import { createHash, timingSafeEqual } from 'node:crypto';
import { type Database, workspaceMembers } from '@hookline/db';
import { verifyDashboardToken } from '@hookline/shared/dashboard-token';
import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { CONFIG, type Config } from './config.js';
import { DATABASE } from './database.module.js';
import type { ManagementRequest } from './workspace.js';

const SCHEME = 'Bearer ';

export function bearer(request: {
  headers: { authorization?: string | undefined };
}): string | undefined {
  const header = request.headers.authorization;
  return header?.startsWith(SCHEME) ? header.slice(SCHEME.length) : undefined;
}

/**
 * Protects the management API, which takes two credentials until API keys arrive: the
 * one admin key, and a dashboard token for a signed-in user. Either way, the guard
 * decides the workspace.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ManagementRequest>();
    const credential = bearer(request);
    if (!credential) throw new UnauthorizedException();

    if (isSameKey(credential, this.config.adminApiKey)) {
      // The one admin key acts in one workspace, the default one outside tests.
      request.workspaceId = this.config.adminWorkspaceId;
      return true;
    }

    const workspaceId = await this.memberWorkspace(credential);
    if (!workspaceId) throw new UnauthorizedException();
    request.workspaceId = workspaceId;
    return true;
  }

  /** The token's workspace, if its user is a member of it now. */
  private async memberWorkspace(token: string): Promise<string | undefined> {
    const key = this.config.dashboardTokenPublicKey;
    if (!key) return undefined;
    const claims = await verifyDashboardToken(key, 'management', token);
    if (!claims) return undefined;
    const [member] = await this.db
      .select({ workspaceId: workspaceMembers.workspaceId })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.userId, claims.userId),
          eq(workspaceMembers.workspaceId, claims.workspaceId),
        ),
      );
    return member?.workspaceId;
  }
}

// Hashing gives equal lengths, so the comparison does not reveal the key's length.
const digest = (value: string) => createHash('sha256').update(value).digest();
const isSameKey = (candidate: string, expected: string) =>
  timingSafeEqual(digest(candidate), digest(expected));
