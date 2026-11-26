import { DEFAULT_WORKSPACE_ID } from '@hookline/db';
import { type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { AdminGuard } from './admin.guard.js';
import type { Config } from './config.js';

const adminApiKey = 'k'.repeat(40);
const guard = new AdminGuard({ adminApiKey, adminWorkspaceId: DEFAULT_WORKSPACE_ID } as Config);

const request = (authorization: string | undefined) =>
  ({
    switchToHttp: () => ({ getRequest: () => ({ headers: { authorization } }) }),
  }) as ExecutionContext;

describe('AdminGuard', () => {
  it('allows the admin key', () => {
    expect(guard.canActivate(request(`Bearer ${adminApiKey}`))).toBe(true);
  });

  it('puts the configured workspace on the request, ignoring any the caller sent', () => {
    const sent = {
      headers: { authorization: `Bearer ${adminApiKey}`, 'x-workspace-id': 'other' },
      workspaceId: 'other',
    };

    guard.canActivate({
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
  ])('rejects %s', (_name, authorization) => {
    expect(() => guard.canActivate(request(authorization))).toThrow(UnauthorizedException);
  });
});
