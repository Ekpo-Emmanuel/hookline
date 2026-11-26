import { API_KEY_PREFIX, apiKeys, type Database, hashApiKey, workspaceMembers } from '@hookline/db';
import { verifyDashboardToken } from '@hookline/shared/dashboard-token';
import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { CONFIG, type Config } from './config.js';
import { DATABASE } from './database.module.js';
import type { ManagementRequest, Principal } from './workspace.js';

const SCHEME = 'Bearer ';

export function bearer(request: {
  headers: { authorization?: string | undefined };
}): string | undefined {
  const header = request.headers.authorization;
  return header?.startsWith(SCHEME) ? header.slice(SCHEME.length) : undefined;
}

const lastUseIsOld = sql<boolean>`(${apiKeys.lastUsedAt} IS NULL
  OR ${apiKeys.lastUsedAt} < now() - interval '1 minute')`;

interface Accepted {
  workspaceId: string;
  principal: Principal;
}

/**
 * Protects the management API, which takes two credentials: a workspace's API key, and
 * a dashboard token for a signed-in user. Either way, the guard decides the workspace.
 */
@Injectable()
export class ManagementGuard implements CanActivate {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ManagementRequest>();
    const credential = bearer(request);
    if (!credential) throw new UnauthorizedException();

    // The prefix only picks which check to make. Neither kind can pass the other's.
    const accepted = credential.startsWith(API_KEY_PREFIX)
      ? await this.apiKey(credential)
      : await this.member(credential);
    if (!accepted) throw new UnauthorizedException();
    request.workspaceId = accepted.workspaceId;
    request.principal = accepted.principal;
    return true;
  }

  /** The key's workspace, unless it is unknown or revoked. Asked on every request. */
  private async apiKey(key: string): Promise<Accepted | undefined> {
    const [found] = await this.db
      .select({ id: apiKeys.id, workspaceId: apiKeys.workspaceId, stale: lastUseIsOld })
      .from(apiKeys)
      .where(and(eq(apiKeys.keyHash, hashApiKey(key)), isNull(apiKeys.revokedAt)));
    if (!found) return undefined;
    // The condition is repeated, so that requests arriving together write once.
    if (found.stale) {
      await this.db
        .update(apiKeys)
        .set({ lastUsedAt: sql`now()` })
        .where(and(eq(apiKeys.id, found.id), lastUseIsOld));
    }
    return { workspaceId: found.workspaceId, principal: { kind: 'api-key' } };
  }

  /** The token's workspace, if its user is a member of it now. */
  private async member(token: string): Promise<Accepted | undefined> {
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
    if (!member) return undefined;
    return { workspaceId: member.workspaceId, principal: { kind: 'user', userId: claims.userId } };
  }
}

/**
 * For what only a signed-in person may do: an API key gets 403. It runs after
 * ManagementGuard, and answers before any row is looked up, so it tells nothing about
 * what exists.
 */
@Injectable()
export class SignedInUserGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const { principal } = context.switchToHttp().getRequest<ManagementRequest>();
    if (principal?.kind !== 'user') {
      throw new ForbiddenException('Only a signed-in dashboard user can do this');
    }
    return true;
  }
}
