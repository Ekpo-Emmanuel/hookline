/**
 * Everything about an ingest request that can be decided before its body is read, in
 * this order: the declared length, the client address's record of unknown tokens, the
 * token, and the workspace's limit. So only a request for a real source, within its
 * workspace's limit, can make the API hold a body.
 *
 * It runs ahead of the body parser, outside Nest, so it answers for itself.
 */
import { type Database, sources } from '@hookline/db';
import { addressKey, type RateLimiter } from '@hookline/limits';
import { Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Request, RequestHandler, Response } from 'express';
import type { Config } from '../config.js';
import { hashIngestToken } from '../sources/ingest-token.js';

export type IngestSource = typeof sources.$inferSelect;

/** An ingest request that the gate let through. */
export type IngestRequest = Request & { ingestSource?: IngestSource };

const MESSAGES = {
  404: 'Not Found',
  413: 'Request body too large',
  429: 'Too many requests',
  500: 'Internal server error',
} as const;

function refuse(response: Response, status: keyof typeof MESSAGES, retryAfterSeconds?: number) {
  if (retryAfterSeconds !== undefined) {
    response.setHeader('Retry-After', String(Math.max(1, retryAfterSeconds)));
  }
  // The body has not been read, so the connection is not kept for another request.
  response.setHeader('Connection', 'close');
  response.status(status).json({ statusCode: status, message: MESSAGES[status] });
}

export function ingestGate({
  db,
  limiter,
  config,
}: {
  db: Database;
  limiter: RateLimiter;
  config: Config;
}): RequestHandler {
  const logger = new Logger('IngestGate');

  const admit = async (request: IngestRequest, response: Response): Promise<boolean> => {
    const token = /^\/([^/]+)\/?$/.exec(request.path)?.[1];
    if (request.method !== 'POST' || token === undefined) {
      refuse(response, 404);
      return false;
    }

    // Without the header, the parser still cuts the body off at the limit.
    if (Number(request.headers['content-length'] ?? 0) > config.ingestMaxBodyBytes) {
      refuse(response, 413);
      return false;
    }

    // Only looked at here. A request is counted once its token turns out to be unknown,
    // so that the many requests of real sources from one provider's address are not.
    const address = addressKey(request.ip);
    const rule = config.limits.unknownIngestToken;
    const guesses = await limiter.check('ingest-unknown', address, rule, 'peek');
    if (!guesses.allowed) {
      refuse(response, 429, guesses.retryAfterSeconds);
      return false;
    }

    const [source] = await db
      .select()
      .from(sources)
      .where(eq(sources.ingestTokenHash, hashIngestToken(token)));
    if (!source) {
      await limiter.check('ingest-unknown', address, rule, 'charge');
      refuse(response, 404);
      return false;
    }

    const room = await limiter.check('ingest', source.workspaceId, config.limits.ingest);
    if (!room.allowed) {
      // The ID only: the URL holds the token.
      logger.warn(`Refused a request over the limit of source ${source.id}'s workspace`);
      refuse(response, 429, room.retryAfterSeconds);
      return false;
    }

    request.ingestSource = source;
    return true;
  };

  return (request, response, next) => {
    admit(request, response).then(
      (admitted) => {
        if (admitted) next();
      },
      (error: unknown) => {
        // Never the message: a database error includes the query's parameters.
        const name = error instanceof Error ? error.name : 'unknown error';
        logger.error(`Could not check an ingest request: ${name}`);
        refuse(response, 500);
      },
    );
  };
}
