import { NextResponse } from 'next/server';
import { publicRedirectUrl } from '@/core/auth/publicRedirect';
import { requestOrigin } from '@/core/auth/requestOrigin';
import { VIEW_MESSAGES, endViewCookies, exitViewUpstream, isInView, viewReturnPath } from '@/core/auth/loginAs';

/**
 * POST /api/auth/login-as/exit: leaves the «Ver como» (login-as S5). Closes the view in the
 * backend (best effort), gives the administrator their own cookies back and answers where to
 * return: Setup › Usuarios › that person (JSON `{success, redirectTo}`, or a 303 for a form).
 */
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<NextResponse> {
  if (requestOrigin(req) === 'foreign') {
    return NextResponse.json({ error: 'Solicitud no permitida desde otro origen.' }, { status: 403 });
  }
  if (!isInView(req)) return NextResponse.json({ error: VIEW_MESSAGES.notInView }, { status: 409 });
  await exitViewUpstream(req);
  const redirectTo = viewReturnPath(req);
  const response =
    req.headers.get('sec-fetch-dest') === 'document'
      ? NextResponse.redirect(publicRedirectUrl(req, redirectTo), 303)
      : NextResponse.json({ success: true, redirectTo });
  endViewCookies(response, req);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
