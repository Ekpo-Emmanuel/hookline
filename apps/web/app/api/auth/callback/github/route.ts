/**
 * GitHub sends the browser here after sign-in. This is the only part of Better Auth
 * that is served over HTTP: signing in and out are Server Actions, which call it
 * directly. It needs no session, because it makes one.
 */
import { handleSignInCallback } from '@/lib/auth';

export function GET(request: Request): Promise<Response> {
  return handleSignInCallback(request);
}
