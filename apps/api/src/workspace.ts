import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

/** A management request after the admin guard has accepted it. */
export type ManagementRequest = Request & { workspaceId?: string };

/**
 * The workspace a management request acts in. It comes from the guard, never from the
 * request itself, so multi-tenancy only has to change the guard.
 */
export const WorkspaceId = createParamDecorator((_data: unknown, context: ExecutionContext) => {
  const { workspaceId } = context.switchToHttp().getRequest<ManagementRequest>();
  // Only a guarded route has one. Failing is safer than guessing.
  if (!workspaceId) throw new Error('No workspace: is the route missing AdminGuard?');
  return workspaceId;
});
