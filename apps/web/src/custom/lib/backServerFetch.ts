import { cookies } from 'next/headers';
import { backendFetch } from '@/core/lib/backend/backendFetch';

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
  // Public Host of the ambient request goes to the backend (tenant by
  // subdomain); base URL comes from the single resolver.
  const res = await backendFetch(null, `/api${path.startsWith('/') ? path : `/${path}`}`, {
    method: init.method,
    body: typeof init.body === 'string' ? init.body : undefined,
    signal: init.signal ?? undefined,
    headers: {
      ...(init.body != null ? { 'Content-Type': 'application/json' } : {}),
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...((init.headers as Record<string, string> | undefined) ?? {}),
    },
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

