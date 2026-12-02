/**
 * Fills the local demo workspace, so that the dashboard is not empty: two sources, two
 * destinations that point at the local sink, three routes, and a few signed events.
 *
 * It goes through the real API, as any client would, so that secrets are encrypted and
 * events are verified, stored and delivered the usual way. It makes an API key for the
 * run and revokes it at the end, whatever happens. Nothing here is printed that could
 * be used afterwards: no key, no signing secret, no ingest URL.
 *
 * Safe to repeat: if the demo sources are there, it does nothing.
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { LOCAL_DEV_WORKSPACE } from '@hookline/shared/local-only';
import { eq } from 'drizzle-orm';
import type { Database } from './client.js';
import { insertApiKey } from './api-keys.js';
import { apiKeys } from './schema/api-keys.js';

export const DEMO_SOURCES = ['Demo GitHub', 'Demo Stripe'] as const;
const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '[::1]', 'api']);

/**
 * The API key goes to this address, so it must be this machine or the Compose service
 * named `api`: nowhere a stranger could be listening.
 */
export function assertLocalApiUrl(value: string): URL {
  const url = URL.parse(value);
  if (
    !url ||
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    !LOCAL_NAMES.has(url.hostname) ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new Error('SEED_API_URL must be an origin on localhost, 127.0.0.1, [::1] or api');
  }
  return url;
}

export interface SeedSummary {
  created: boolean;
  sources: number;
  destinations: number;
  routes: number;
  events: number;
}

interface Options {
  db: Database;
  /** Where the API listens, as seen from here. */
  apiUrl: string;
  /** Where the worker will find the sink, as seen from there. */
  sinkUrl?: string;
  workspaceId?: string;
  log?: (line: string) => void;
}

class ApiError extends Error {}

const hmacHex = (secret: string, text: string) =>
  createHmac('sha256', secret).update(text).digest('hex');

export async function seedDemo({
  db,
  apiUrl,
  sinkUrl = 'http://sink:4000',
  workspaceId = LOCAL_DEV_WORKSPACE.id,
  log = () => undefined,
}: Options): Promise<SeedSummary> {
  const base = assertLocalApiUrl(apiUrl);
  const { key, row } = await insertApiKey(db, { workspaceId, name: 'demo seed', createdBy: null });
  try {
    const call = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(new URL(path, base), {
        method,
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        // The path and the status only: a body could echo what was sent.
        throw new ApiError(`${method} ${path} answered ${String(response.status)}`);
      }
      const text = await response.text();
      return (text ? JSON.parse(text) : null) as unknown;
    };

    const existing = (await call('GET', '/sources')) as { name: string }[];
    if (existing.some(({ name }) => (DEMO_SOURCES as readonly string[]).includes(name))) {
      log('The demo data is already there. Nothing was changed.');
      return { created: false, sources: 0, destinations: 0, routes: 0, events: 0 };
    }

    const githubSecret = randomBytes(24).toString('hex');
    const stripeSecret = `whsec_${randomBytes(24).toString('hex')}`;
    const make = async <T>(path: string, body: unknown) => (await call('POST', path, body)) as T;
    const github = await make<{ id: string; ingestUrl: string }>('/sources', {
      name: 'Demo GitHub',
      provider: 'github',
      signingSecret: githubSecret,
    });
    const stripe = await make<{ id: string; ingestUrl: string }>('/sources', {
      name: 'Demo Stripe',
      provider: 'stripe',
      signingSecret: stripeSecret,
    });
    const sink = await make<{ id: string }>('/destinations', {
      name: 'Local sink',
      url: `${sinkUrl}/hook`,
    });
    // The sink answers 500 on this path whatever its switch says, so that retries and
    // the circuit breaker can be seen without touching anything.
    const failing = await make<{ id: string }>('/destinations', {
      name: 'Local sink (always fails)',
      url: `${sinkUrl}/fail`,
    });
    for (const [sourceId, destinationId] of [
      [github.id, sink.id],
      [github.id, failing.id],
      [stripe.id, sink.id],
    ] as const) {
      await make('/routes', { sourceId, destinationId });
    }

    // The path only: the address in the answer is for the host, not for here.
    const ingest = async (url: string, headers: Record<string, string>, body: string) => {
      const response = await fetch(new URL(new URL(url).pathname, base), {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new ApiError(`ingest answered ${String(response.status)}`);
    };

    const githubEvents = ['push', 'pull_request', 'issues', 'star'];
    for (const type of githubEvents) {
      const body = JSON.stringify({ action: type, repository: { full_name: 'demo/hookline' } });
      await ingest(
        github.ingestUrl,
        {
          'x-github-event': type,
          'x-github-delivery': randomUUID(),
          'x-hub-signature-256': `sha256=${hmacHex(githubSecret, body)}`,
        },
        body,
      );
    }
    const stripeEvents = ['charge.succeeded', 'invoice.paid', 'payment_intent.created'];
    for (const type of stripeEvents) {
      const body = JSON.stringify({
        id: `evt_demo_${randomBytes(8).toString('hex')}`,
        type,
        data: { object: { amount: 4200, currency: 'usd' } },
      });
      const timestamp = String(Math.floor(Date.now() / 1000));
      await ingest(
        stripe.ingestUrl,
        {
          'stripe-signature': `t=${timestamp},v1=${hmacHex(stripeSecret, `${timestamp}.${body}`)}`,
        },
        body,
      );
    }

    const summary = {
      created: true,
      sources: 2,
      destinations: 2,
      routes: 3,
      events: githubEvents.length + stripeEvents.length,
    };
    log(
      `Made ${String(summary.sources)} sources, ${String(summary.destinations)} destinations, ` +
        `${String(summary.routes)} routes and ${String(summary.events)} events.`,
    );
    return summary;
  } finally {
    // The key was for this run only.
    await db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, row.id));
  }
}
