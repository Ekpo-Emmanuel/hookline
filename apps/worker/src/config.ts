import { DEFAULT_QUEUE_PREFIX } from '@hookline/queue';
import { loadTargetPolicy, type TargetPolicy } from '@hookline/shared/destinations';
import { parseEncryptionKey } from '@hookline/shared/secrets';
import { z } from 'zod';

export const CONFIG = Symbol('CONFIG');

export interface Config {
  databaseUrl: string;
  redisUrl: string;
  queuePrefix: string;
  secretEncryptionKey: Buffer;
  targetPolicy: TargetPolicy;
  concurrency: number;
  timeoutMs: number;
  leaseMs: number;
  sweepIntervalMs: number;
  shutdownGraceMs: number;
}

const milliseconds = (fallback: number) => z.coerce.number().int().positive().default(fallback);

const environment = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  QUEUE_PREFIX: z.string().min(1).default(DEFAULT_QUEUE_PREFIX),
  SECRET_ENCRYPTION_KEY: z.string().transform((value, context) => {
    try {
      return parseEncryptionKey(value);
    } catch {
      context.addIssue({ code: 'custom', message: 'must be 32 bytes, encoded as base64' });
      return z.NEVER;
    }
  }),
  PUBLIC_BASE_URL: z.url({ protocol: /^https?$/ }),
  NODE_ENV: z.string().optional(),
  DELIVERY_ALLOWED_PRIVATE_TARGETS: z.string().optional(),
  LOCAL_ONLY_DELIVERY_HOSTS: z.string().optional(),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(200).default(20),
  DELIVERY_TIMEOUT_MS: milliseconds(15_000),
  DELIVERY_LEASE_MS: milliseconds(60_000),
  SWEEP_INTERVAL_MS: milliseconds(5000),
  SHUTDOWN_GRACE_MS: milliseconds(20_000),
});

/** Fails at startup on bad configuration. Messages never include the values. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = environment.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(`Invalid configuration:\n  ${problems.join('\n  ')}`);
  }
  const values = result.data;
  // A lease close to the timeout would let a second worker start while the first is
  // still sending.
  if (values.DELIVERY_LEASE_MS < 2 * values.DELIVERY_TIMEOUT_MS) {
    throw new Error(
      'Invalid configuration:\n  DELIVERY_LEASE_MS: must be at least twice the timeout',
    );
  }

  return {
    databaseUrl: values.DATABASE_URL,
    redisUrl: values.REDIS_URL,
    queuePrefix: values.QUEUE_PREFIX,
    secretEncryptionKey: values.SECRET_ENCRYPTION_KEY,
    targetPolicy: loadTargetPolicy({
      nodeEnv: values.NODE_ENV,
      allowedPrivateTargets: values.DELIVERY_ALLOWED_PRIVATE_TARGETS,
      localDeliveryHosts: values.LOCAL_ONLY_DELIVERY_HOSTS,
      publicBaseUrl: values.PUBLIC_BASE_URL,
    }),
    concurrency: values.WORKER_CONCURRENCY,
    timeoutMs: values.DELIVERY_TIMEOUT_MS,
    leaseMs: values.DELIVERY_LEASE_MS,
    sweepIntervalMs: values.SWEEP_INTERVAL_MS,
    shutdownGraceMs: values.SHUTDOWN_GRACE_MS,
  };
}
