/** safePost with a name from LOCAL_ONLY_DELIVERY_HOSTS. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { isLocalNetworkAddress, loadTargetPolicy } from '@hookline/shared/destinations';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Resolve, safePost } from './safe-post.js';

const interfaces = Object.values(networkInterfaces()).flatMap((list) => list ?? []);
/**
 * A private IPv4 address of this machine, which is on a network it is attached to, as a
 * Compose neighbour is. CI machines and most networks give one.
 */
const own = interfaces
  .filter((entry) => !entry.internal && entry.family === 'IPv4')
  .map((entry) => entry.address)
  .find((address) => isLocalNetworkAddress(address, interfaces));

let requests = 0;
const servers: http.Server[] = [];
let port = 0;

/** Listens on every address, so a request that got through anywhere is counted. */
beforeAll(async () => {
  const server = http.createServer((_request, response) => {
    requests++;
    response.writeHead(200).end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
  servers.push(server);
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

beforeEach(() => {
  requests = 0;
});

const policy = (allowed: boolean) =>
  loadTargetPolicy({
    nodeEnv: 'production',
    allowedPrivateTargets: undefined,
    localDeliveryHosts: allowed ? `sink:${String(port)}` : undefined,
    publicBaseUrl: 'http://localhost:3000',
  });

const answers =
  (...addresses: string[]): Resolve =>
  () =>
    Promise.resolve(
      addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
    );

const send = (resolve: Resolve, options: { allowed?: boolean; scheme?: string } = {}) =>
  safePost({
    url: `${options.scheme ?? 'http'}://sink:${String(port)}/hook`,
    headers: {},
    body: Buffer.from('{}'),
    policy: policy(options.allowed ?? true),
    timeoutMs: 2000,
    resolve,
  });

describe('a listed local name', () => {
  it.skipIf(own === undefined)('is reached on a network this machine is on', async () => {
    const result = await send(answers(own ?? ''));

    expect(result).toMatchObject({ kind: 'response', status: 200 });
    expect(requests).toBe(1);
  });

  it.each([
    ['loopback', ['127.0.0.1']],
    ['IPv6 loopback', ['::1']],
    ['cloud metadata', ['169.254.169.254']],
    ['IPv6 cloud metadata', ['fd00:ec2::254']],
    ['a public address', ['93.184.216.34']],
    ['a private network that this machine is not on', ['10.254.253.252']],
    ['a good address beside a bad one', [own ?? '10.254.253.252', '127.0.0.1']],
    ['nothing', []],
  ])('sends nothing when it resolves to %s', async (_what, addresses) => {
    const result = await send(answers(...addresses));

    expect(result.kind).toBe('failure');
    expect(requests).toBe(0);
  });

  it.skipIf(own === undefined)('is not reached while the allowance is off', async () => {
    // Over https, which production accepts, so only the address rule can stop it.
    const result = await send(answers(own ?? ''), { allowed: false, scheme: 'https' });

    expect(result).toMatchObject({ kind: 'failure', outcome: 'blocked_address' });
    expect(requests).toBe(0);
  });
});
