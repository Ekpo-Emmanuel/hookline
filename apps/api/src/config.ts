import type { KeyObject } from 'node:crypto';
import { DEFAULT_WORKSPACE_ID } from '@hookline/db';
import { DEFAULT_QUEUE_PREFIX } from '@hookline/queue';
import { parsePublicKey } from '@hookline/shared/dashboard-token';
import { loadTargetPolicy, type TargetPolicy } from '@hookline/shared/destinations';
import { parseEncryptionKey } from '@hookline/shared/secrets';
import { z } from 'zod';

export const CONFIG = Symbol('CONFIG');

export const DEFAULT_INGEST_MAX_BODY_BYTES = 5 * 1024 * 1024;

export interface Config {
  databaseUrl: string;
  redisUrl: string;
  queuePrefix: string;
  adminApiKey: string;
  /**
   * The workspace that the admin key acts in: always the default one when loaded from the
   * environment. No variable sets it. Tests change it to act as another workspace.
   */
  adminWorkspaceId: string;
  secretEncryptionKey: Buffer;
  /** Checks the dashboard's tokens. Without it, none is accepted. */
  dashboardTokenPublicKey: KeyObject | undefined;
  /** The GitHub account that gets the default workspace. Without it, nobody does. */
  defaultWorkspaceOwnerGithubId: string | undefined;
  /** Origin that ingest URLs are built from, without a trailing slash. */
  publicBaseUrl: string;
  ingestMaxBodyBytes: number;
  targetPolicy: TargetPolicy;
  port: number;
}

const environment = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  QUEUE_PREFIX: z.string().min(1).default(DEFAULT_QUEUE_PREFIX),
  ADMIN_API_KEY: z.string().min(32, 'must be at least 32 characters'),
  SECRET_ENCRYPTION_KEY: z.string().transform((value, context) => {
    try {
      return parseEncryptionKey(value);
    } catch {
      context.addIssue({ code: 'custom', message: 'must be 32 bytes, encoded as base64' });
      return z.NEVER;
    }
  }),
  DASHBOARD_TOKEN_PUBLIC_KEY: z
    .string()
    .optional()
    .transform((value, context) => {
      // An empty line in .env means unset.
      if (!value) return undefined;
      try {
        return parsePublicKey(value);
      } catch {
        context.addIssue({ code: 'custom', message: 'must be an Ed25519 public key, base64' });
        return z.NEVER;
      }
    }),
  DEFAULT_WORKSPACE_OWNER_GITHUB_ID: z
    .string()
    .regex(/^([1-9][0-9]*)?$/, 'must be a numeric GitHub user ID')
    .optional()
    .transform((value) => (value === '' ? undefined : value)),
  PUBLIC_BASE_URL: z.url({ protocol: /^https?$/ }),
  INGEST_MAX_BODY_BYTES: z.coerce.number().int().positive().default(DEFAULT_INGEST_MAX_BODY_BYTES),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  NODE_ENV: z.string().optional(),
  DELIVERY_ALLOWED_PRIVATE_TARGETS: z.string().optional(),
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

  return {
    databaseUrl: values.DATABASE_URL,
    redisUrl: values.REDIS_URL,
    queuePrefix: values.QUEUE_PREFIX,
    adminApiKey: values.ADMIN_API_KEY,
    adminWorkspaceId: DEFAULT_WORKSPACE_ID,
    secretEncryptionKey: values.SECRET_ENCRYPTION_KEY,
    dashboardTokenPublicKey: values.DASHBOARD_TOKEN_PUBLIC_KEY,
    defaultWorkspaceOwnerGithubId: values.DEFAULT_WORKSPACE_OWNER_GITHUB_ID,
    publicBaseUrl: values.PUBLIC_BASE_URL.replace(/\/+$/, ''),
    ingestMaxBodyBytes: values.INGEST_MAX_BODY_BYTES,
    targetPolicy: loadTargetPolicy({
      nodeEnv: values.NODE_ENV,
      allowedPrivateTargets: values.DELIVERY_ALLOWED_PRIVATE_TARGETS,
      publicBaseUrl: values.PUBLIC_BASE_URL,
    }),
    port: values.PORT,
  };
}
