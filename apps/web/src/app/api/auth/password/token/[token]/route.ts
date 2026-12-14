import { NextResponse } from 'next/server';
import type { PasswordTokenInfo } from '@vantegrate/api-types';
import { PUBLIC_PASSWORD_MESSAGES as m, callBackend, fail, relayFailure } from '../../_public';

export const dynamic = 'force-dynamic';

/**
 * GET /api/auth/password/token/{token}: BFF over `GET /api/v1/auth/password/token/{token}`.
 * Public: tells the holder of a link what it is for (`invite` / `reset`) or why it is dead
 * (410 `LINK_INVALID` / `LINK_EXPIRED`). The token is never echoed back.
 */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ token: string }> },
) {
  const { token } = await ctx.params;
  if (!token) return fail(m.invalid, 410, { code: 'LINK_INVALID' });
  const out = await callBackend(req, `/api/v1/auth/password/token/${encodeURIComponent(token)}`, {
    method: 'GET',
  });
  if (!out.ok) return out.response;
  if (out.upstream.status === 200) {
    const info = out.upstream.body as unknown as PasswordTokenInfo;
    return NextResponse.json(
      {
        purpose: info.purpose,
        displayName: info.displayName,
        emailMasked: info.emailMasked,
        expiresAt: info.expiresAt,
      } satisfies PasswordTokenInfo,
      { headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } },
    );
  }
  return relayFailure(out.upstream);
}
