/**
 * Next.js reads the nonce from the Content-Security-Policy *request* header and puts
 * it on the scripts that it renders, so the proxy sets the policy on both the request
 * and the response.
 */
export function contentSecurityPolicy({
  nonce,
  development,
}: {
  nonce: string;
  development: boolean;
}): string {
  return [
    "default-src 'self'",
    // React needs eval in development only, to rebuild server error stacks.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    // A nonce would switch 'unsafe-inline' off, and the dev server injects styles.
    `style-src 'self' ${development ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    // The UI components position themselves with style attributes, which cannot carry
    // a nonce. This does not allow <style> elements.
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    // Signing in is a form whose answer redirects to GitHub. Without JavaScript the
    // browser checks that redirect against this list too.
    "form-action 'self' https://github.com",
    "frame-ancestors 'none'",
  ].join('; ');
}

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  // Nothing is sent to other sites. Not "no-referrer": that also makes a browser send
  // "Origin: null" with a form that is posted without JavaScript, and Server Actions
  // check Origin.
  'Referrer-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
};
