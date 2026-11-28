import { spawn } from 'node:child_process';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { isBlockedAddress, loadTargetPolicy } from '@hookline/shared/destinations';
import { generate } from 'selfsigned';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startReceiver } from '../testing/receiver.js';
import { type PostRequest, type Resolve, safePost } from './safe-post.js';

let receiver: Awaited<ReturnType<typeof startReceiver>>;

beforeAll(async () => {
  receiver = await startReceiver();
});

afterAll(async () => {
  await receiver.close();
});

beforeEach(() => {
  receiver.requests.length = 0;
  receiver.respondWith((response) => response.writeHead(200).end('ok'));
});

/** Development allows http, so only the address rules can stop a request. */
const policy = (allowedPrivateTargets = '', publicBaseUrl = 'https://hooks.hookline.test') =>
  loadTargetPolicy({ nodeEnv: 'development', allowedPrivateTargets, publicBaseUrl });

const post = (overrides: Partial<PostRequest> = {}) =>
  safePost({
    url: receiver.url,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from('{}'),
    policy: policy(receiver.target),
    timeoutMs: 2000,
    ...overrides,
  });

const answers =
  (...addresses: string[]): Resolve =>
  () =>
    Promise.resolve(
      addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
    );

/** Lets a hostname reach the local receiver. Everything else stays blocked. */
const allowTestLoopback = (address: string) => address !== '127.0.0.1' && isBlockedAddress(address);

const named = (hostname = 'receiver.example.test') =>
  `http://${hostname}:${String(receiver.port)}/hook?a=1`;

const failed = (outcome: string) => ({ kind: 'failure', outcome });

describe('sending', () => {
  it('posts the exact bytes and headers', async () => {
    const body = Buffer.from([0x7b, 0x00, 0xff, 0x0d, 0x0a, 0x7d]);

    const result = await post({ body, headers: { 'x-test': 'yes' } });

    expect(result).toMatchObject({ kind: 'response', status: 200, snippet: 'ok' });
    const [request] = receiver.requests;
    expect(request).toMatchObject({ method: 'POST', path: '/hook' });
    expect(request?.body.equals(body)).toBe(true);
    expect(request?.headers).toMatchObject({ 'x-test': 'yes', 'content-length': '6' });
  });

  it.each([301, 302, 303, 307, 308])('does not follow a %i redirect', async (status) => {
    receiver.respondWith((response) => response.writeHead(status, { location: '/followed' }).end());

    expect(await post()).toMatchObject({ kind: 'response', status });
    expect(receiver.requests.map((request) => request.path)).toEqual(['/hook']);
  });

  it('returns Retry-After', async () => {
    receiver.respondWith((response) => response.writeHead(429, { 'retry-after': '30' }).end());

    expect(await post()).toMatchObject({ status: 429, retryAfter: '30' });
  });

  it('keeps at most 2 KiB of the response, without NUL characters', async () => {
    receiver.respondWith((response) => response.writeHead(500).end(`a\0b${'x'.repeat(100_000)}`));

    const result = await post();

    expect(result).toMatchObject({ kind: 'response', status: 500 });
    const snippet = result.kind === 'response' ? result.snippet : '';
    expect(snippet.startsWith('abx')).toBe(true);
    expect(snippet).toHaveLength(2047);
  });

  it('stops reading an endless response without waiting for the timeout', async () => {
    receiver.respondWith((response) => {
      response.writeHead(200);
      const pump = () => {
        while (!response.destroyed && response.write('y'.repeat(4096)));
        if (!response.destroyed) response.once('drain', pump);
      };
      pump();
    });
    const started = Date.now();

    expect(await post({ timeoutMs: 10_000 })).toMatchObject({ status: 200 });
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe('failures', () => {
  it('times out when there is no response', async () => {
    receiver.respondWith(() => undefined);

    expect(await post({ timeoutMs: 200 })).toMatchObject(failed('timeout'));
  });

  it('treats a 2xx with a stalled body as a response', async () => {
    receiver.respondWith((response) => response.writeHead(200).write('partial'));

    expect(await post({ timeoutMs: 300 })).toMatchObject({
      kind: 'response',
      status: 200,
      snippet: 'partial',
    });
  });

  it('applies the deadline to DNS', async () => {
    const result = await post({
      url: named(),
      resolve: () => new Promise(() => undefined),
      timeoutMs: 200,
    });

    expect(result).toMatchObject(failed('timeout'));
  });

  it('reports a refused connection', async () => {
    const closed = await startReceiver();
    await closed.close();

    const result = await post({ url: closed.url, policy: policy(closed.target) });

    expect(result).toMatchObject(failed('connection_error'));
  });

  it('reports a failed DNS lookup', async () => {
    const result = await post({
      url: named(),
      resolve: () => Promise.reject(new Error('ENOTFOUND')),
    });

    expect(result).toMatchObject(failed('connection_error'));
  });

  it('stops when the worker aborts it', async () => {
    const shutdown = new AbortController();
    receiver.respondWith(() => {
      shutdown.abort();
    });

    expect(await post({ signal: shutdown.signal })).toMatchObject(failed('aborted'));
  });

  it('sends nothing if already aborted', async () => {
    expect(await post({ signal: AbortSignal.abort() })).toMatchObject(failed('aborted'));
    expect(receiver.requests).toEqual([]);
  });

  it('returns an invalid header as a failure instead of throwing', async () => {
    const result = await post({ headers: { 'x-test': 'a\r\nb' } });

    expect(result).toMatchObject(failed('internal_error'));
  });
});

describe('SSRF protection', () => {
  async function expectBlocked(overrides: Partial<PostRequest>) {
    expect(await post(overrides)).toMatchObject(failed('blocked_address'));
    expect(receiver.requests).toEqual([]);
  }

  it('blocks an IP literal that is not allowlisted', async () => {
    await expectBlocked({ policy: policy() });
  });

  it.each([
    '127.0.0.1',
    '10.0.0.5',
    '172.16.1.1',
    '192.168.0.10',
    '169.254.169.254',
    '100.100.100.200',
    '0.0.0.0',
    '::1',
    'fe80::1',
    'fd00:ec2::254',
    '::ffff:127.0.0.1',
  ])('blocks a name that resolves to %s', async (address) => {
    await expectBlocked({ url: named(), policy: policy(), resolve: answers(address) });
  });

  it('gives a DNS answer no allowlist exception', async () => {
    // 127.0.0.1 with this port is listed, but only as a literal in the URL.
    await expectBlocked({ url: named(), resolve: answers('127.0.0.1') });
  });

  it('rejects mixed answers if any address is blocked', async () => {
    await expectBlocked({
      url: named(),
      resolve: answers('127.0.0.1', '10.0.0.1'),
      isBlocked: allowTestLoopback,
    });
  });

  it('connects to the address it checked, resolving only once (DNS rebinding)', async () => {
    let lookups = 0;
    // A second lookup would point the connection somewhere else.
    const rebinding: Resolve = (hostname) =>
      answers(++lookups === 1 ? '127.0.0.1' : '10.255.255.1')(hostname);

    const result = await post({ url: named(), resolve: rebinding, isBlocked: allowTestLoopback });

    // The name does not exist in real DNS, so only the pinned address could work.
    expect(result).toMatchObject({ kind: 'response', resolvedAddress: '127.0.0.1' });
    expect(lookups).toBe(1);
    expect(receiver.requests[0]?.headers.host).toBe(
      `receiver.example.test:${String(receiver.port)}`,
    );
    expect(receiver.requests[0]?.path).toBe('/hook?a=1');
  });

  it('checks again on every attempt', async () => {
    const options = { url: named(), isBlocked: allowTestLoopback };

    expect(await post({ ...options, resolve: answers('127.0.0.1') })).toMatchObject({
      status: 200,
    });
    expect(await post({ ...options, resolve: answers('169.254.169.254') })).toMatchObject(
      failed('blocked_address'),
    );
    expect(receiver.requests).toHaveLength(1);
  });

  it("blocks a destination on Hookline's own host at delivery time", async () => {
    let lookups = 0;

    await expectBlocked({
      url: named('hooks.hookline.test'),
      isBlocked: () => false,
      resolve: (hostname) => {
        lookups++;
        return answers('127.0.0.1')(hostname);
      },
    });
    expect(lookups).toBe(0);
  });

  it('rechecks the protocol of a stored URL', async () => {
    const production = loadTargetPolicy({
      nodeEnv: 'production',
      allowedPrivateTargets: '',
      publicBaseUrl: 'https://hooks.hookline.test',
    });

    await expectBlocked({ url: named(), policy: production, isBlocked: () => false });
  });
});

describe('TLS with a pinned address', () => {
  let server: https.Server;
  let certificate: string;
  let port: number;
  const serverNames: (string | undefined)[] = [];

  beforeAll(async () => {
    const pem = await generate([{ name: 'commonName', value: 'receiver.example.test' }], {
      algorithm: 'sha256',
      keySize: 2048,
      extensions: [
        { name: 'basicConstraints', cA: true },
        { name: 'subjectAltName', altNames: [{ type: 2, value: 'receiver.example.test' }] },
      ],
    });
    certificate = pem.cert;
    server = https.createServer({ key: pem.private, cert: pem.cert }, (request, response) => {
      const socket = request.socket as { servername?: string };
      serverNames.push(socket.servername);
      response.writeHead(200).end('secure');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    ({ port } = server.address() as AddressInfo);
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const securePost = (hostname: string, ca?: string) =>
    post({
      url: `https://${hostname}:${String(port)}/`,
      resolve: answers('127.0.0.1'),
      isBlocked: allowTestLoopback,
      ca,
    });

  it('verifies the certificate against the hostname, and sends it as SNI', async () => {
    expect(await securePost('receiver.example.test', certificate)).toMatchObject({
      status: 200,
      snippet: 'secure',
    });
    expect(serverNames.at(-1)).toBe('receiver.example.test');
  });

  it('rejects a certificate for another hostname', async () => {
    expect(await securePost('other.example.test', certificate)).toMatchObject(failed('tls_error'));
  });

  it('rejects an untrusted certificate', async () => {
    expect(await securePost('receiver.example.test')).toMatchObject(failed('tls_error'));
  });
});

describe('environment proxy', () => {
  it('is not used, although the environment configures one', async () => {
    const proxy = await startReceiver((response) => response.writeHead(502).end('proxy'));
    // Node reads proxy settings at startup, so this needs a new process.
    const script = `
      import http from 'node:http';
      const { safePost } = await import(process.env.MODULE);
      const result = await safePost({
        url: 'http://receiver.example.test:' + process.env.PORT + '/guarded',
        headers: {}, body: Buffer.from('{}'), timeoutMs: 2000,
        policy: {
          allowHttp: true,
          allowedPrivateTargets: new Set(),
          localHosts: new Set(),
          publicBaseUrl: 'https://x.test',
        },
        resolve: async () => [{ address: '127.0.0.1', family: 4 }],
        isBlocked: () => false,
      });
      // Control: a plain request in the same process does go to the proxy.
      await new Promise((done) =>
        http.get('http://control.example.test/control', (r) => r.resume().on('end', done))
          .on('error', done));
      console.log(result.status);
    `;
    const proxyUrl = `http://127.0.0.1:${String(proxy.port)}`;
    const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
      env: {
        ...process.env,
        NODE_USE_ENV_PROXY: '1',
        HTTP_PROXY: proxyUrl,
        http_proxy: proxyUrl,
        NO_PROXY: '',
        no_proxy: '',
        PORT: String(receiver.port),
        // The compiled module: `pnpm test` builds before it runs.
        MODULE: new URL('../../dist/delivery/safe-post.js', import.meta.url).href,
      },
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    await new Promise((resolve) => child.on('exit', resolve));
    await proxy.close();

    expect(output.trim()).toBe('200');
    expect(receiver.requests.map((request) => request.path)).toEqual(['/guarded']);
    expect(proxy.requests.map((request) => request.path)).toEqual([
      'http://control.example.test/control',
    ]);
  });
});
