import { cookies } from 'next/headers';
import { backendFetch } from '@/core/lib/backend/backendFetch';
import { BackendError, parseProblem } from '@/core/lib/errors/userError';

/**
 * Server-side fetch for RSC: reads the session cookie, forwards it as a
 * raw `Cookie:` header (Stage 7B-2 transport), and calls
 * `${BACK_URL}/api/v1/...` (Rust mount). Used by customer/order/product pages.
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
  return serverFetch<T>('/api/v1', path, init);
}

/**
 * Same transport for the Rust routes kept OUTSIDE `/api/v1` (external-consumer
 * contract, ADR D49: `/api/assistant-runtime-configs`, `/api/products`, ...).
 */
export async function backServerFetchLegacy<T>(path: string, init: RequestInit = {}): Promise<T> {
  return serverFetch<T>('/api', path, init);
}

async function serverFetch<T>(prefix: string, path: string, init: RequestInit): Promise<T> {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get('vantegrate_session')?.value;
  const cookieHeader = sessionToken ? `vantegrate_session=${sessionToken}` : '';
  const method = init.method ?? 'GET';
  // The query string can carry personal data (searches): it stays out of the log.
  const where = `${prefix}${path.startsWith('/') ? path : `/${path}`}`;
  const logged = { method, path: where.split('?')[0] };
  let res: Response;
  let text = '';
  try {
    // Public Host of the ambient request goes to the backend (tenant by
    // subdomain); base URL comes from the single resolver.
    res = await backendFetch(null, where, {
      method: init.method,
      body: typeof init.body === 'string' ? init.body : undefined,
      signal: init.signal ?? undefined,
      headers: {
        ...(init.body != null ? { 'Content-Type': 'application/json' } : {}),
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        ...((init.headers as Record<string, string> | undefined) ?? {}),
      },
    });
    // Soft-delete / restore (and other void endpoints) return 204 with an empty
    // body. Calling res.json() on that throws SyntaxError and surfaces a false
    // failure to the user even though the mutation succeeded.
    if (res.status !== 204 && res.headers?.get('content-length') !== '0') {
      text = await res.text();
    }
  } catch (err: unknown) {
    // Next control flow (redirect, notFound, dynamic usage) travels as an error with a digest.
    if (typeof (err as { digest?: unknown })?.digest === 'string' || init.signal?.aborted) {
      throw err;
    }
    console.error('[backend] unreachable', { ...logged, cause: causeOf(err) });
    throw new BackendError(502);
  }
  if (!res.ok) {
    const body = parseProblem(text);
    if (res.status >= 500) {
      console.error('[backend] failure', {
        ...logged,
        status: res.status,
        code: body?.code,
        traceId: body?.traceId,
      });
    }
    throw new BackendError(res.status, body);
  }
  if (!text) {
    return undefined as T;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    console.error('[backend] unreadable answer', { ...logged, status: res.status });
    throw new BackendError(502);
  }
}

function causeOf(err: unknown): string {
  const e = err as { name?: unknown; message?: unknown; cause?: { code?: unknown } };
  return [e?.name, e?.cause?.code, e?.message].filter(Boolean).join(' ');
}
