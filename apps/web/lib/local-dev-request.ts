/**
 * Which requests may use the local development sign-in.
 *
 * These checks are **not** what keeps strangers out: whoever sends a request chooses
 * its headers. That is done by publishing the dashboard's port on the loopback
 * interface only. The checks refuse what a browser or a proxy reports honestly: another
 * website's page, a name that was pointed at this machine, and a proxy that forwards
 * public traffic.
 */

/** `localhost`, `127.0.0.1` or `[::1]`, with or without a port, and nothing else. */
const LOCAL_AUTHORITY = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/;

/** Headers in which a proxy may name the host that the client asked for. */
const FORWARDED_HOST_HEADERS = [
  'x-forwarded-host',
  'x-original-host',
  'x-host',
  'x-forwarded-server',
] as const;

function isLocalAuthority(value: string): boolean {
  const match = LOCAL_AUTHORITY.exec(value);
  return match !== null && Number(match[1] ?? 0) <= 65_535;
}

/** Every `host=` in a `Forwarded` header (RFC 7239). A part with no `=` is refused. */
function forwardedIsLocal(value: string): boolean {
  return value.split(/[,;]/).every((part) => {
    const at = part.indexOf('=');
    if (at < 0) return false;
    if (part.slice(0, at).trim().toLowerCase() !== 'host') return true;
    const host = part.slice(at + 1).trim();
    return isLocalAuthority(/^"(.*)"$/.exec(host)?.[1] ?? host);
  });
}

/**
 * Why a request may not sign in, as the name of the header at fault, or null if it may.
 * Only a header's name is returned, never its value. `Headers` joins repeated headers
 * with a comma, which `Host` and `Origin` never match.
 */
export function localDevRequestProblem(headers: Headers, baseUrl: string): string | null {
  const host = headers.get('host');
  if (host === null || !isLocalAuthority(host)) return 'host';
  for (const name of FORWARDED_HOST_HEADERS) {
    const value = headers.get(name);
    if (value !== null && !value.split(',').every((entry) => isLocalAuthority(entry.trim()))) {
      return name;
    }
  }
  const forwarded = headers.get('forwarded');
  if (forwarded !== null && !forwardedIsLocal(forwarded)) return 'forwarded';
  if (headers.get('origin') !== new URL(baseUrl).origin) return 'origin';
  return null;
}
