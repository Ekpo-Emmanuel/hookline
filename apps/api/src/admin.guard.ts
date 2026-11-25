import { createHash, timingSafeEqual } from 'node:crypto';
import { DEFAULT_WORKSPACE_ID } from '@hookline/db';
import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { CONFIG, type Config } from './config.js';
import type { ManagementRequest } from './workspace.js';

const SCHEME = 'Bearer ';

/** One shared key protects the management API until API keys arrive in Phase 5. */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<ManagementRequest>();
    const header = request.headers.authorization;
    if (
      !header?.startsWith(SCHEME) ||
      !isSameKey(header.slice(SCHEME.length), this.config.adminApiKey)
    ) {
      throw new UnauthorizedException();
    }
    // The one admin key acts in the default workspace.
    request.workspaceId = DEFAULT_WORKSPACE_ID;
    return true;
  }
}

// Hashing gives equal lengths, so the comparison does not reveal the key's length.
const digest = (value: string) => createHash('sha256').update(value).digest();
const isSameKey = (candidate: string, expected: string) =>
  timingSafeEqual(digest(candidate), digest(expected));
