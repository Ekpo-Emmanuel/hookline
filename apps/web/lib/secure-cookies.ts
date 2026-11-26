/** Cookies are Secure everywhere except under `next dev`. */
export const usesSecureCookies = (nodeEnv: string | undefined) => nodeEnv !== 'development';
