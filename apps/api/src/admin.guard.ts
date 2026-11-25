import { createHash, timingSafeEqual } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { CONFIG, type Config } from './config.js';

const SCHEME = 'Bearer ';

/** One shared key protects the management API until API keys arrive in Phase 5. */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  canActivate(context: ExecutionContext): boolean {
    const header = context.switchToHttp().getRequest<Request>().headers.authorization;
    if (
      !header?.startsWith(SCHEME) ||
      !isSameKey(header.slice(SCHEME.length), this.config.adminApiKey)
    ) {
      throw new UnauthorizedException();
    }
    return true;
  }
}

// Hashing gives equal lengths, so the comparison does not reveal the key's length.
const digest = (value: string) => createHash('sha256').update(value).digest();
const isSameKey = (candidate: string, expected: string) =>
  timingSafeEqual(digest(candidate), digest(expected));
