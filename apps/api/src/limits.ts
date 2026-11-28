/** The API's rate limiter. The numbers are in limit-rules.ts. */
import { createRateLimiter, type RateLimiter } from '@hookline/limits';
import {
  Global,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { Response } from 'express';
import { CONFIG, type Config } from './config.js';

const ERROR_LOG_INTERVAL_MS = 10_000;

@Injectable()
export class LimiterService implements OnApplicationShutdown {
  readonly limiter: RateLimiter;
  private lastErrorLog = 0;

  constructor(@Inject(CONFIG) config: Config) {
    const logger = new Logger('RateLimits');
    this.limiter = createRateLimiter({
      redisUrl: config.redisUrl,
      prefix: config.queuePrefix,
      onError: (error) => {
        if (Date.now() - this.lastErrorLog < ERROR_LOG_INTERVAL_MS) return;
        this.lastErrorLog = Date.now();
        logger.warn(`Redis is not available, so limits are per process: ${error.message}`);
      },
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.limiter.close();
  }
}

@Global()
@Module({ providers: [LimiterService], exports: [LimiterService] })
export class LimitsModule {}

/** Refuses with 429 and says when to try again. */
export function tooManyRequests(response: Response, retryAfterSeconds: number): never {
  response.setHeader('Retry-After', String(Math.max(1, retryAfterSeconds)));
  throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);
}
