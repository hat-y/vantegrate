import { cookies } from 'next/headers';

/**
 * Dead-code mirror of `src/core/lib/backServerFetch.ts`.
 *
 * No consumer in this repo imports this file (the canonical helper is
 * `@/core/lib/backServerFetch`). Kept in sync so an accidental revival
 * (e.g. copy-paste, IDE auto-import) does not regress the
 * `Authorization: Bearer` transport after the cookie-session-auth cutover.
 *
 * Stage 7B-2: forward the session cookie as a raw `Cookie:` header
 * instead of constructing `Authorization: Bearer ${token}`. See the
 * canonical implementation for the rationale.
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

