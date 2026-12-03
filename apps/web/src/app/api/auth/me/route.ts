import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

function upstreamBaseUrl(): string {
  const url =
    process.env.BACK_URL ??
    process.env.BRAVIK_BACK_URL ??
    process.env.BRAVIK_API_URL ??
    'http://localhost:3001';
  return url.replace(/\/$/, '');
}

/**
 * GET /api/auth/me — BFF proxy to bravik-back /api/auth/me.
 *
 * Stage 7B-2 (cookie-session-auth, option A): we forward the request to
 * the upstream using the raw `Cookie:` header instead of constructing
 * an `Authorization: Bearer` header. The upstream now accepts either
 * (it looks at the cookie first, then falls back to Bearer), so this
 * produces a single, uniform transport regardless of how the browser
 * sends the cookie.
 *
 * Returns effective permissions (role ∪ PS ∪ groups − muting).
 *
 * Failure modes:
 *   - No session cookie → 401 (the upstream would also refuse, but we
 *     short-circuit to avoid a needless round-trip).
 *   - Upstream non-OK → mirror the upstream status + body verbatim.
 *   - Network failure → 502 with `{ error, detail }`.
 */
export async function GET(req: Request) {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get('vantegrate_session')?.value;
  if (!sessionToken) {
    return NextResponse.json({ error: 'No autenticado.' }, { status: 401 });
  }

  // Read the raw Cookie header from the inbound request so we can forward
  // it verbatim. The access token is HttpOnly — the browser includes it
  // in the same Header when we set the cookie on the BFF response, so
  // the inbound Cookie header carries the value the upstream expects.
  const rawCookieHeader = req.headers.get('cookie') ?? '';

  try {
    const res = await fetch(`${upstreamBaseUrl()}/api/auth/me`, {
      headers: { Cookie: rawCookieHeader },
      cache: 'no-store',
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      return NextResponse.json(
        {
          error:
            (body as { message?: string }).message ?? 'No se pudo cargar /me.',
        },
        { status: res.status },
      );
    }
    return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return NextResponse.json(
      {
        error: 'Upstream /me no disponible.',
        detail: err instanceof Error ? err.message : undefined,
      },
      { status: 502 },
    );
  }
}


