import type { IncomingHttpHeaders } from 'node:http';
import type { sourceProvider } from '@hookline/db';
import {
  type SignatureResult,
  verifyGitHubSignature,
  verifyStripeSignature,
} from '@hookline/shared/signatures';
import { z } from 'zod';

export interface ProviderEvent {
  providerEventId: string;
  eventType: string;
}

interface Provider {
  verify(rawBody: Buffer, headers: IncomingHttpHeaders, secret: string): SignatureResult;
  /** Returns undefined if the ID or type is missing. Call only after `verify`. */
  identify(rawBody: Buffer, headers: IncomingHttpHeaders): ProviderEvent | undefined;
}

// Bounded because the ID is indexed. Postgres text cannot contain NUL.
const identifier = z
  .string()
  .min(1)
  .max(255)
  .refine((value) => !value.includes('\0'));

const providerEvent = z.object({ providerEventId: identifier, eventType: identifier });

const stripeBody = z.object({ id: z.unknown(), type: z.unknown() });

const header = (headers: IncomingHttpHeaders, name: string) => {
  const value = headers[name];
  return typeof value === 'string' ? value : undefined;
};

export const providers: Record<(typeof sourceProvider.enumValues)[number], Provider> = {
  stripe: {
    verify: (rawBody, headers, secret) =>
      verifyStripeSignature({ rawBody, secret, header: header(headers, 'stripe-signature') }),
    identify: (rawBody) => {
      const body = stripeBody.safeParse(parseJson(rawBody));
      if (!body.success) return undefined;
      return providerEvent.safeParse({ providerEventId: body.data.id, eventType: body.data.type })
        .data;
    },
  },
  github: {
    verify: (rawBody, headers, secret) =>
      verifyGitHubSignature({ rawBody, secret, header: header(headers, 'x-hub-signature-256') }),
    // Neither header is signed. See the README on replay protection.
    identify: (_rawBody, headers) =>
      providerEvent.safeParse({
        providerEventId: header(headers, 'x-github-delivery'),
        eventType: header(headers, 'x-github-event'),
      }).data,
  },
};

function parseJson(rawBody: Buffer): unknown {
  try {
    return JSON.parse(rawBody.toString('utf8'));
  } catch {
    return undefined;
  }
}
