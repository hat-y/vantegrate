/**
 * Where a browser request comes from, for endpoints with a side effect that a
 * cross-site page must not trigger (logout). Evidence, strongest first:
 *   1. `Sec-Fetch-Site` (set by the browser, not forgeable by a page):
 *      same-origin / none (typed URL, bookmark) -> 'same'; cross-site and
 *      same-site (e.g. another tenant subdomain) -> 'foreign'.
 *   2. `Origin`, then `Referer`, compared with the public host of this request.
 * No evidence at all is 'unknown' (a non-browser client, or a browser that
 * sends neither): callers decide whether that is acceptable.
 */
export type RequestOrigin = 'same' | 'foreign' | 'unknown';

function publicHost(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  return (forwarded || req.headers.get('host') || new URL(req.url).host).toLowerCase();
}

function hostOf(value: string): string | null {
  try {
    return new URL(value).host.toLowerCase();
  } catch {
    return null;
  }
}

export function requestOrigin(req: Request): RequestOrigin {
  const site = req.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (site === 'same-origin' || site === 'none') return 'same';
  if (site) return 'foreign';

  const own = publicHost(req);
  for (const name of ['origin', 'referer'] as const) {
    const value = req.headers.get(name);
    if (!value) continue;
    const host = hostOf(value);
    return host !== null && host === own ? 'same' : 'foreign';
  }
  return 'unknown';
}
