import { generateKeyPairSync } from 'node:crypto';
/** The client against a real HTTP server that answers as each test asks. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { apiGet } from './api-client';
import { loadApiConfig } from './api-config';

const KEY = 'k'.repeat(32);
let server: Server;
let baseUrl: string;
let answer: (response: ServerResponse) => void;
const requests: IncomingMessage[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    requests.push(request);
    answer(response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

afterEach(() => {
  requests.length = 0;
  vi.restoreAllMocks();
});

const reply =
  (status: number, body: string, headers: Record<string, string> = {}) =>
  (response: ServerResponse) => {
    response.writeHead(status, headers).end(body);
  };

const schema = z.object({ a: z.number() });
const get = (query?: URLSearchParams) => apiGet({ baseUrl, token: KEY }, '/things', schema, query);

describe('the API client', () => {
  it('sends the key and the query, and returns what matches the schema', async () => {
    answer = reply(200, '{"a":1,"extra":true}');

    expect(await get(new URLSearchParams({ b: 'x y' }))).toEqual({ ok: true, data: { a: 1 } });

    expect(requests[0]?.url).toBe('/things?b=x+y');
    expect(requests[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it.each([
    [400, 'bad-request'],
    [401, 'unauthorized'],
    [404, 'not-found'],
    [500, 'unexpected'],
  ])('reports status %i as %s', async (status, problem) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answer = reply(status, '{"a":1}');

    expect(await get()).toEqual({ ok: false, problem });
  });

  it.each(['{"a":"1"}', 'not json'])('refuses the response %s', async (body) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answer = reply(200, body);

    expect(await get()).toEqual({ ok: false, problem: 'unexpected' });
  });

  it('does not follow a redirect, which would resend the request', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answer = reply(302, '', { location: '/elsewhere' });

    expect(await get()).toEqual({ ok: false, problem: 'unreachable' });
    expect(requests).toHaveLength(1);
  });

  it('reports an API that is not there', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const result = await apiGet({ baseUrl: 'http://127.0.0.1:1', token: KEY }, '/x', schema);

    expect(result).toEqual({ ok: false, problem: 'unreachable' });
  });

  it('logs neither the key, the query nor the response', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answer = reply(200, '{"a":"private-response"}');

    await get(new URLSearchParams({ eventType: 'private-filter' }));

    expect(log.mock.calls).toEqual([['API read failed: /things: unexpected']]);
  });
});

describe('the API configuration', () => {
  const privateKey = generateKeyPairSync('ed25519')
    .privateKey.export({ format: 'der', type: 'pkcs8' })
    .toString('base64');
  const load = (url: string | undefined, key: string | undefined = privateKey) =>
    loadApiConfig({ HOOKLINE_API_URL: url, DASHBOARD_TOKEN_PRIVATE_KEY: key });

  it.each([
    ['https://api.example.com', 'https://api.example.com'],
    ['https://api.example.com/', 'https://api.example.com'],
    ['http://127.0.0.1:3000', 'http://127.0.0.1:3000'],
    ['http://localhost:3000', 'http://localhost:3000'],
    ['http://[::1]:3000', 'http://[::1]:3000'],
  ])('accepts %s', (url, baseUrl) => {
    expect(load(url)).toMatchObject({ baseUrl });
  });

  it.each([
    undefined,
    'api.example.com',
    'http://api.example.com',
    'http://127.0.0.1.example.com',
    'ftp://127.0.0.1',
    'https://api.example.com/v1',
    'https://api.example.com?x=1',
    'https://user:pass@api.example.com',
  ])('refuses the URL %s', (url) => {
    expect(() => load(url)).toThrow('HOOKLINE_API_URL');
  });

  it('refuses a value that is not a private key, without printing it', () => {
    expect(() => load('https://api.example.com', 'c2VjcmV0')).toThrow(
      /DASHBOARD_TOKEN_PRIVATE_KEY: must be an Ed25519 private key, base64$/,
    );
  });
});
