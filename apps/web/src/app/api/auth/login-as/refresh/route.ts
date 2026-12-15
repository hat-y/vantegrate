import { NextResponse } from 'next/server';
import { VIEW_MESSAGES, endViewCookies, isInView, renewView, setViewToken, viewReturnPath } from '@/core/auth/loginAs';

/**
 * POST /api/auth/login-as/refresh: renews the «Ver como» token before it expires (login-as S5).
 * 200 `{success, expiresIn}` with the new view token; 401 `{ended: true, redirectTo}` when the
 * backend closed the view (the admin cookies are restored); 502 keeps everything as is.
 */
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<NextResponse> {
  if (!isInView(req)) return NextResponse.json({ error: VIEW_MESSAGES.notInView }, { status: 409 });
  const outcome = await renewView(req);
  if (outcome.kind === 'unavailable') {
    return NextResponse.json({ error: VIEW_MESSAGES.unavailable }, { status: 502 });
  }
  if (outcome.kind === 'ended') {
    const response = NextResponse.json(
      { error: VIEW_MESSAGES.ended, ended: true, redirectTo: viewReturnPath(req) },
      { status: 401 },
    );
    endViewCookies(response, req);
    return response;
  }
  const response = NextResponse.json({ success: true, expiresIn: outcome.expiresIn });
  setViewToken(response, outcome.accessToken);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
