import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

/** Who is asking. A user is known by ID. A key only needs to be known as a key. */
export type Principal = { kind: 'user'; userId: string } | { kind: 'api-key' };

/** A management request after the management guard has accepted it. */
export type ManagementRequest = Request & { workspaceId?: string; principal?: Principal };

/**
 * The workspace a management request acts in. It comes from the guard, never from the
 * request itself.
 */
export const WorkspaceId = createParamDecorator((_data: unknown, context: ExecutionContext) => {
  const { workspaceId } = context.switchToHttp().getRequest<ManagementRequest>();
  // Only a guarded route has one. Failing is safer than guessing.
  if (!workspaceId) throw new Error('No workspace: is the route missing ManagementGuard?');
  return workspaceId;
});

/** The signed-in user. Only for routes that SignedInUserGuard protects. */
export const UserId = createParamDecorator((_data: unknown, context: ExecutionContext) => {
  const { principal } = context.switchToHttp().getRequest<ManagementRequest>();
  if (principal?.kind !== 'user') {
    throw new Error('No user: is the route missing SignedInUserGuard?');
  }
  return principal.userId;
});
