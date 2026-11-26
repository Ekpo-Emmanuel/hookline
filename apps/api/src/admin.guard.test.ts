import { type Database, DEFAULT_WORKSPACE_ID } from '@hookline/db';
import { type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { AdminGuard } from './admin.guard.js';
import type { Config } from './config.js';

const adminApiKey = 'k'.repeat(40);
// No public key, so only the admin key can pass, and the database is never used.
const guard = new AdminGuard(
  { adminApiKey, adminWorkspaceId: DEFAULT_WORKSPACE_ID } as Config,
  undefined as unknown as Database,
);

const request = (authorization: string | undefined) =>
  ({
    switchToHttp: () => ({ getRequest: () => ({ headers: { authorization } }) }),
  }) as ExecutionContext;

describe('AdminGuard', () => {
  it('allows the admin key', async () => {
    await expect(guard.canActivate(request(`Bearer ${adminApiKey}`))).resolves.toBe(true);
  });

  it('puts the configured workspace on the request, ignoring any the caller sent', async () => {
    const sent = {
      headers: { authorization: `Bearer ${adminApiKey}`, 'x-workspace-id': 'other' },
      workspaceId: 'other',
    };

    await guard.canActivate({
      switchToHttp: () => ({ getRequest: () => sent }),
    } as unknown as ExecutionContext);

    expect(sent.workspaceId).toBe(DEFAULT_WORKSPACE_ID);
  });

  it.each([
    ['no header', undefined],
    ['no scheme', adminApiKey],
    ['another scheme', `Basic ${adminApiKey}`],
    ['an empty key', 'Bearer '],
    ['a wrong key', `Bearer ${'x'.repeat(40)}`],
    ['a prefix of the key', `Bearer ${adminApiKey.slice(1)}`],
    ['a longer key', `Bearer ${adminApiKey}k`],
  ])('rejects %s', async (_name, authorization) => {
    await expect(guard.canActivate(request(authorization))).rejects.toThrow(UnauthorizedException);
  });
});
