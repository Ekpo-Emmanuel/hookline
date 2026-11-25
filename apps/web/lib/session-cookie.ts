import { SESSION_SECONDS } from './session-token';

/** Cookies are Secure everywhere except under `next dev`. */
export const usesSecureCookies = (nodeEnv: string | undefined) => nodeEnv !== 'development';

/**
 * The __Host- prefix makes the browser insist on Secure, Path=/ and no Domain, so
 * that no other host can set this cookie.
 */
export const sessionCookieName = (secure: boolean) =>
  secure ? '__Host-hookline_session' : 'hookline_session';

export const sessionCookieOptions = (secure: boolean, maxAge = SESSION_SECONDS) => ({
  httpOnly: true,
  secure,
  sameSite: 'strict' as const,
  path: '/',
  maxAge,
});
