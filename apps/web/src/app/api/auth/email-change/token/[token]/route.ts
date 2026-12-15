import { NextResponse } from 'next/server';
import type { EmailChangeTokenInfo } from '@vantegrate/api-types';
import { PUBLIC_PASSWORD_MESSAGES as m, callBackend, fail, relayFailure } from '../../../password/_public';

export const dynamic = 'force-dynamic';

/**
 * GET /api/auth/email-change/token/{token}: BFF over `GET /api/v1/auth/email-change/token/{token}`
 * (user-admin S2). Public: tells the holder of the link which address it confirms, or why it is
 * dead (410 `LINK_INVALID` / `LINK_EXPIRED`). The token is never echoed back.
 */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ token: string }> },
) {
  const { token } = await ctx.params;
  if (!token) return fail(m.invalid, 410, { code: 'LINK_INVALID' });
  const out = await callBackend(req, `/api/v1/auth/email-change/token/${encodeURIComponent(token)}`, {
    method: 'GET',
  });
  if (!out.ok) return out.response;
  if (out.upstream.status === 200) {
    const info = out.upstream.body as unknown as EmailChangeTokenInfo;
    return NextResponse.json(
      {
        displayName: info.displayName,
        newEmail: info.newEmail,
        expiresAt: info.expiresAt,
      } satisfies EmailChangeTokenInfo,
      { headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } },
    );
  }
  return relayFailure(out.upstream);
}
