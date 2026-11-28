import type { Database } from '@hookline/db';
import { createRateLimiter } from '@hookline/limits';
import type { Response } from 'express';
import { describe, expect, it } from 'vitest';
import type { Config } from '../config.js';
import { DEFAULT_LIMITS } from '../limit-rules.js';
import { newIngestToken } from '../sources/ingest-token.js';
import { type IngestRequest, ingestGate } from './ingest-gate.js';
import { createUnknownTokens, MAX_UNKNOWN_TOKENS, UNKNOWN_TOKEN_TTL_MS } from './unknown-tokens.js';

describe('remembered unknown tokens', () => {
  it('are forgotten after their time, which use does not extend', () => {
    let time = 0;
    const unknown = createUnknownTokens(() => time);
    unknown.add('a');

    time = UNKNOWN_TOKEN_TTL_MS - 1;
    expect(unknown.has('a')).toBe(true);
    time = UNKNOWN_TOKEN_TTL_MS;
    expect(unknown.has('a')).toBe(false);
    expect(unknown.size).toBe(0);
  });

  it('are limited in number, and the least recently used goes first', () => {
    const unknown = createUnknownTokens(() => 0);
    unknown.add('kept');
    for (let i = 0; i < MAX_UNKNOWN_TOKENS - 1; i++) unknown.add(`a${String(i)}`);
    expect(unknown.has('kept')).toBe(true);
    for (let i = 0; i < 100; i++) unknown.add(`b${String(i)}`);

    expect(unknown.size).toBe(MAX_UNKNOWN_TOKENS);
    expect(unknown.has('kept')).toBe(true);
    expect(unknown.has('a0')).toBe(false);
  });
});

describe('the ingest gate', () => {
  it('does not remember a token whose lookup failed', async () => {
    let lookups = 0;
    // The first lookup fails; later ones find nothing.
    const db = {
      select: () => ({
        from: () => ({
          where: () =>
            ++lookups === 1 ? Promise.reject(new Error('no database')) : Promise.resolve([]),
        }),
      }),
    } as unknown as Database;
    const gate = ingestGate({
      db,
      limiter: createRateLimiter({ redisUrl: undefined, prefix: 'test' }),
      config: { ingestMaxBodyBytes: 1000, limits: DEFAULT_LIMITS } as Config,
    });
    const token = newIngestToken();
    const send = () =>
      new Promise<number>((resolve) => {
        const request = { method: 'POST', path: `/${token}`, headers: {}, ip: '203.0.113.1' };
        let status = 0;
        const response = {
          setHeader: () => response,
          status: (code: number) => {
            status = code;
            return response;
          },
          json: () => {
            resolve(status);
          },
        };
        void gate(request as unknown as IngestRequest, response as unknown as Response, () => {
          resolve(200);
        });
      });

    expect(await send()).toBe(500);
    expect(await send()).toBe(404);
    expect(lookups).toBe(2);
    // Now it is remembered.
    expect(await send()).toBe(404);
    expect(lookups).toBe(2);
  });
});
