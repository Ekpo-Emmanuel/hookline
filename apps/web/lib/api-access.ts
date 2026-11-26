/**
 * What a request to the API needs for the signed-in user: where the API is, and a new
 * token that names the user and their workspace.
 */
import 'server-only';
import { signDashboardToken } from '@hookline/shared/dashboard-token';
import { cache } from 'react';
import { z } from 'zod';
import { type ApiConfig, apiSend, type WriteProblem } from './api-client';
import { type ApiSettings, loadApiConfig } from './api-config';
import { requireSession } from './auth';

const workspaceAnswer = z.object({ workspaceId: z.uuid() });

/** Asked once per request. The API makes the workspace the first time. */
const workspaceOf = cache(async (userId: string, settings: ApiSettings) => {
  const token = await signDashboardToken(settings.tokenKey, { purpose: 'onboarding', userId });
  return apiSend(
    { baseUrl: settings.baseUrl, token },
    'POST',
    '/dashboard/workspace',
    workspaceAnswer,
  );
});

const settings = cache(() => loadApiConfig(process.env));

export type ApiAccess = { ok: true; config: ApiConfig } | { ok: false; problem: WriteProblem };

export async function apiAccess(): Promise<ApiAccess> {
  const { userId } = await requireSession();
  const api = settings();
  const workspace = await workspaceOf(userId, api);
  if (!workspace.ok) return { ok: false, problem: workspace.problem };
  const token = await signDashboardToken(api.tokenKey, {
    purpose: 'management',
    userId,
    workspaceId: workspace.data.workspaceId,
  });
  return { ok: true, config: { baseUrl: api.baseUrl, token } };
}
