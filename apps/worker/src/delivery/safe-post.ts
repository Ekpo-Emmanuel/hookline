/**
 * The only way the worker sends a request to a destination. It is the SSRF protection:
 * it resolves the name itself, refuses blocked addresses, and connects to exactly the
 * addresses it checked, so that a second DNS answer cannot redirect the connection.
 *
 * It uses node:http, which never follows redirects, with a new agent per request, which
 * uses no environment proxy and no pooled connection.
 */
import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { networkInterfaces } from 'node:os';
import { RESPONSE_SNIPPET_MAX_CHARS } from '@hookline/db';
import {
  checkDestinationUrl,
  isBlockedAddress,
  isLocalNetworkAddress,
  type LocalInterface,
  type TargetPolicy,
} from '@hookline/shared/destinations';

const MAX_RESPONSE_BYTES = 16 * 1024;

export interface ResolvedAddress {
  address: string;
  family: number;
}

export type Resolve = (hostname: string) => Promise<ResolvedAddress[]>;

const systemResolve: Resolve = (hostname) => lookup(hostname, { all: true, order: 'verbatim' });

export type FailureOutcome =
  'timeout' | 'connection_error' | 'tls_error' | 'blocked_address' | 'aborted' | 'internal_error';

export type PostResult =
  | {
      kind: 'response';
      status: number;
      retryAfter: string | undefined;
      snippet: string;
      resolvedAddress: string;
    }
  | { kind: 'failure'; outcome: FailureOutcome; error: string; resolvedAddress?: string };

export interface PostRequest {
  url: string;
  headers: Record<string, string>;
  body: Buffer;
  policy: TargetPolicy;
  /** One deadline for everything: DNS, connect, TLS, headers and body. */
  timeoutMs: number;
  /** Cancels the request when the worker shuts down. */
  signal?: AbortSignal | undefined;
  /** Replaced only by tests. */
  resolve?: Resolve | undefined;
  /** Replaced only by tests, to reach a local server through a hostname. */
  isBlocked?: ((address: string) => boolean) | undefined;
  /** Replaced only by tests. */
  interfaces?: (() => LocalInterface[]) | undefined;
  /** Replaced only by tests, to trust a generated certificate. */
  ca?: string | undefined;
}

const systemInterfaces = (): LocalInterface[] =>
  Object.values(networkInterfaces()).flatMap((list) => list ?? []);

const TIMED_OUT = Symbol('timed out');

// A function, so that TypeScript does not assume the value is unchanged after an await.
const isAborted = (signal: AbortSignal) => signal.aborted;

/** Never throws: every failure is a result, so that it can be recorded. */
export async function safePost(request: PostRequest): Promise<PostResult> {
  const deadline = new AbortController();
  const timer = setTimeout(() => {
    deadline.abort(TIMED_OUT);
  }, request.timeoutMs);
  const signal = request.signal
    ? AbortSignal.any([deadline.signal, request.signal])
    : deadline.signal;

  try {
    return await send(request, signal);
  } catch (error) {
    if (signal.aborted) return interrupted(signal);
    return failure('internal_error', describe(error));
  } finally {
    clearTimeout(timer);
  }
}

async function send(request: PostRequest, signal: AbortSignal): Promise<PostResult> {
  if (signal.aborted) return interrupted(signal);

  // The stored URL is checked again: the rules or PUBLIC_BASE_URL may have changed.
  const checked = checkDestinationUrl(request.url, request.policy);
  if (!checked.ok) return failure('blocked_address', checked.problem);
  const { url, host, family, port, allowlisted, localHost } = checked;

  let addresses: ResolvedAddress[];
  if (family !== 0) {
    // Node does not call `lookup` for an IP literal, so it is checked here.
    addresses = [{ address: host, family }];
  } else {
    try {
      addresses = await abortable((request.resolve ?? systemResolve)(host), signal);
    } catch (error) {
      if (isAborted(signal)) return interrupted(signal);
      return failure('connection_error', `DNS lookup failed: ${describe(error)}`);
    }
  }
  const [first] = addresses;
  if (!first) return failure('connection_error', 'DNS lookup returned no addresses');

  // One blocked address rejects the destination. `allowlisted` is true only for a
  // listed IP literal, so a DNS answer never gets that exception. A listed local name
  // has the opposite rule: every address must be on the local network.
  let isBlocked = request.isBlocked ?? isBlockedAddress;
  if (localHost) {
    const interfaces = (request.interfaces ?? systemInterfaces)();
    isBlocked = (address) => !isLocalNetworkAddress(address, interfaces);
  }
  const blocked = allowlisted ? undefined : addresses.find((entry) => isBlocked(entry.address));
  if (blocked) {
    return failure(
      'blocked_address',
      localHost
        ? 'A local name resolves outside the local network'
        : 'Resolves to a private or reserved address',
      blocked.address,
    );
  }

  // Returns only what was checked, whatever DNS would answer now.
  const pinnedLookup: LookupFunction = (_hostname, options, callback) => {
    if (options.all) callback(null, addresses);
    else callback(null, first.address, first.family);
  };

  return new Promise<PostResult>((resolve) => {
    let resolvedAddress = first.address;
    let response: http.IncomingMessage | undefined;
    const chunks: Buffer[] = [];
    let received = 0;
    let settled = false;

    const settle = (result: PostResult) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      outgoing.destroy();
      resolve(result);
    };

    /** The status decides the result, even if reading the body is cut short. */
    const settleResponse = (incoming: http.IncomingMessage) => {
      settle({
        kind: 'response',
        status: incoming.statusCode ?? 0,
        retryAfter: incoming.headers['retry-after'],
        snippet: toSnippet(Buffer.concat(chunks)),
        resolvedAddress,
      });
    };

    const onAbort = () => {
      if (response) settleResponse(response);
      else settle({ ...interrupted(signal), resolvedAddress });
    };

    const onError = (error: unknown) => {
      if (response) settleResponse(response);
      else settle(failure(classify(error), describe(error), resolvedAddress));
    };

    const transport = url.protocol === 'https:' ? https : http;
    const outgoing = transport.request({
      method: 'POST',
      hostname: host,
      port,
      path: `${url.pathname}${url.search}`,
      headers: { ...request.headers, 'content-length': String(request.body.length) },
      agent: false,
      lookup: pinnedLookup,
      ...(request.ca === undefined ? {} : { ca: request.ca }),
    });

    outgoing.on('socket', (socket) => {
      socket.once('connect', () => {
        resolvedAddress = socket.remoteAddress ?? resolvedAddress;
      });
    });
    outgoing.on('error', onError);
    // Covers endings without a response or an error, such as a protocol upgrade.
    outgoing.on('close', () => {
      if (!response) onError(new Error('The connection closed without a response'));
    });
    outgoing.on('response', (incoming) => {
      response = incoming;
      incoming.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        received += chunk.length;
        if (received >= MAX_RESPONSE_BYTES) settleResponse(incoming);
      });
      incoming.on('end', () => {
        settleResponse(incoming);
      });
      incoming.on('error', onError);
      incoming.on('close', () => {
        settleResponse(incoming);
      });
    });

    signal.addEventListener('abort', onAbort, { once: true });
    outgoing.end(request.body);
  });
}

function failure(outcome: FailureOutcome, error: string, resolvedAddress?: string) {
  return {
    kind: 'failure' as const,
    outcome,
    error,
    ...(resolvedAddress === undefined ? {} : { resolvedAddress }),
  };
}

const interrupted = (signal: AbortSignal) =>
  signal.reason === TIMED_OUT
    ? failure('timeout', 'The request timed out')
    : failure('aborted', 'The worker stopped the request');

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(new Error('aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', onAbort);
    });
  });
}

function classify(error: unknown): FailureOutcome {
  const code = codeOf(error);
  if (code === 'ERR_INVALID_CHAR' || code === 'ERR_HTTP_INVALID_HEADER_VALUE') {
    return 'internal_error';
  }
  return /^(ERR_TLS|ERR_SSL|CERT_|UNABLE_TO_|DEPTH_ZERO|SELF_SIGNED|EPROTO|HOSTNAME_MISMATCH)/.test(
    code,
  )
    ? 'tls_error'
    : 'connection_error';
}

function codeOf(error: unknown): string {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : '';
}

function describe(error: unknown): string {
  const text =
    error instanceof Error ? `${codeOf(error)} ${error.message}`.trim() : 'Unknown error';
  return text.slice(0, 500);
}

/** Postgres text cannot contain NUL. Invalid UTF-8 becomes replacement characters. */
function toSnippet(body: Buffer): string {
  return body.subarray(0, RESPONSE_SNIPPET_MAX_CHARS).toString('utf8').replaceAll('\0', '');
}
