import type { Database } from '@hookline/db';
import type { INestApplication } from '@nestjs/common';
import { type ErrorRequestHandler, json, raw } from 'express';
import type { Config } from './config.js';
import { DATABASE } from './database.module.js';
import { ingestGate } from './ingest/ingest-gate.js';
import { LimiterService } from './limits.js';

const INGEST_PATH = '/i';
const MANAGEMENT_PATHS = [
  '/sources',
  '/destinations',
  '/routes',
  '/deliveries',
  '/events',
  '/dashboard',
  '/api-keys',
];

export function configureBodyParsing(app: INestApplication, config: Config): void {
  // Ahead of the parser: it refuses what it can before a body is read.
  app.use(
    INGEST_PATH,
    ingestGate({
      db: app.get<Database>(DATABASE),
      limiter: app.get(LimiterService).limiter,
      config,
    }),
    raw({
      // Every content type: signatures cover the bytes, whatever they claim to be.
      type: () => true,
      limit: config.ingestMaxBodyBytes,
      // Compressed bodies get 415, so the stored bytes are the bytes received.
      inflate: false,
    }),
  );
  app.use(MANAGEMENT_PATHS, json({ limit: '100kb' }));
  app.use(parserErrorHandler);
}

/** Without this, Express answers parser errors with an HTML page. */
const parserErrorHandler: ErrorRequestHandler = (error, _request, response, next) => {
  const status = statusOf(error);
  if (status === undefined) {
    next(error);
    return;
  }
  const message = status === 413 ? 'Request body too large' : 'Invalid request body';
  response.status(status).json({ statusCode: status, message });
};

function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('status' in error)) return undefined;
  const { status } = error;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : undefined;
}
