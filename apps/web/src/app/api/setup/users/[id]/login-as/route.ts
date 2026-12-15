import { NextRequest, NextResponse } from 'next/server';
import type { LoginAsResponse } from '@vantegrate/api-types';
import { backendFetch } from '@/core/lib/backend/backendFetch';
import { adaptProblemResponse } from '@/core/lib/backend/problem';
import { beginViewCookies, isInView } from '@/core/auth/loginAs';
import { REFRESH_COOKIE_NAME } from '@/core/auth/session-cookie';
import { readCookie } from '@/core/auth/sessionTokens';
import { authorizeSetupAdmin } from '../../../_shared';

/**
 * BFF: POST /api/setup/users/{id}/login-as — opens «Ver como» (login-as S2, S5). Rust:
 * `POST /api/v1/admin/users/{id}/login-as` (grant `tool.login-as:execute`, never an administrator).
 * On success the administrator's own cookies are stashed and the session cookie becomes the view
 * token; a refusal is relayed and changes no cookie.
 */
export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  if (isInView(req)) {
    return NextResponse.json({ error: 'Ya estás viendo como otra persona. Salí primero.' }, { status: 409 });
  }
  const { id } = await ctx.params;
  const adminSession = auth.cookieHeader.slice(auth.cookieHeader.indexOf('=') + 1);

  let upstream: Response;
  try {
    upstream = await adaptProblemResponse(
      await backendFetch(null, `/api/v1/admin/users/${encodeURIComponent(id)}/login-as`, {
        method: 'POST',
        headers: { Cookie: auth.cookieHeader, Accept: 'application/json' },
      }),
    );
  } catch {
    return NextResponse.json({ error: 'No se pudo contactar el servidor. Intentá de nuevo.' }, { status: 502 });
  }
  if (!upstream.ok) {
    const body = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
    return NextResponse.json(body, { status: upstream.status, headers: { 'Cache-Control': 'no-store' } });
  }
  const body = (await upstream.json().catch(() => null)) as Partial<LoginAsResponse> | null;
  if (!body || typeof body.accessToken !== 'string' || !body.accessToken) {
    return NextResponse.json({ error: 'Respuesta inesperada del servidor.' }, { status: 502 });
  }
  const response = NextResponse.json(
    { success: true, expiresIn: typeof body.expiresIn === 'number' && body.expiresIn > 0 ? body.expiresIn : 900 },
    { headers: { 'Cache-Control': 'no-store' } },
  );
  beginViewCookies(response, {
    viewToken: body.accessToken,
    adminSession,
    adminRefresh: readCookie(req, REFRESH_COOKIE_NAME),
    targetId: id,
  });
  return response;
}
