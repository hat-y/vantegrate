import { cookies } from 'next/headers';

/**
 * Server-side fetch for RSC: reads the session cookie, forwards it as a
 * raw `Cookie:` header (Stage 7B-2 transport), and calls
 * `${BACK_URL}/api/...`. Used by customer/order/product pages.
 *
 * Why the raw `Cookie:` header instead of `Authorization: Bearer`:
 *   - The bravik-back upstream now accepts both; the `Cookie:` header
 *     is the canonical transport after the cookie-session-auth cutover.
 *   - Re-building an `Authorization` header from a single token risks
 *     URL-parser interactions (the JWT includes `.` and base64 chars).
 *   - Forwarding the raw header keeps the request lifecycle identical to
 *     what the browser would do, which simplifies operations.
 *
 * The refresh cookie is intentionally NOT forwarded here — it is only
 * consumed by POST /api/auth/refresh. Reading just the session cookie
 * mirrors the JWT subject the upstream expects to verify.
 */
export async function backServerFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get('vantegrate_session')?.value;
  const cookieHeader = sessionToken ? `vantegrate_session=${sessionToken}` : '';
  // Prefer BACK_URL; fall back to the legacy BRAVIK_BACK_URL alias so old
  // .env files keep working during the cutover.
  const base = process.env.BACK_URL ?? process.env.BRAVIK_BACK_URL ?? 'http://localhost:3001';
  const url = `${base}/api${path.startsWith('/') ? path : `/${path}`}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init.body != null ? { 'Content-Type': 'application/json' } : {}),
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(init.headers ?? {}),
    },
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(`backend returned ${res.status}: ${await res.text()}`);
  }
  // Soft-delete / restore (and other void endpoints) return 204 with an empty
  // body. Calling res.json() on that throws SyntaxError and surfaces a false
  // failure to the user even though the mutation succeeded.
  if (res.status === 204 || res.headers.get('content-length') === '0') {
    return undefined as T;
  }
  const text = await res.text();
  if (!text) {
    return undefined as T;
  }
  return JSON.parse(text) as T;
}

