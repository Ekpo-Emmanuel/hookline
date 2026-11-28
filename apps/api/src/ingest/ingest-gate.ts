/**
 * Everything about an ingest request that can be decided before its body is read, in
 * this order: the declared length, the token, and then either the workspace's limit or,
 * for a token that no source has, the client address's limit. So only a request for a
 * real source, within its workspace's limit, can make the API hold a body.
 *
 * The address limit never touches a real token: many sources of one provider send from
 * the same addresses. So it saves no lookups, since only a lookup shows that a token is
 * unknown. It changes the answer from 404 to 429.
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
import { createUnknownTokens } from './unknown-tokens.js';

/** 32 random bytes in base64url, as newIngestToken makes them. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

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
  const unknown = createUnknownTokens();

  const find = async (token: string): Promise<IngestSource | undefined> => {
    // Nothing of another shape was ever issued.
    if (!TOKEN_SHAPE.test(token)) return undefined;
    const hash = hashIngestToken(token);
    if (unknown.has(hash)) return undefined;
    const [source] = await db.select().from(sources).where(eq(sources.ingestTokenHash, hash));
    // Reached only when the lookup worked: a failed one throws.
    if (!source) unknown.add(hash);
    return source;
  };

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

    const source = await find(token);
    if (!source) {
      const guesses = await limiter.check(
        'ingest-unknown',
        addressKey(request.ip),
        config.limits.unknownIngestToken,
      );
      if (guesses.allowed) refuse(response, 404);
      else refuse(response, 429, guesses.retryAfterSeconds);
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
