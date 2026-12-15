import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

/**
 * BFF: POST /api/setup/users/{id}/email (user-admin S2).
 * An administrator asks to change the email of a user of their tenant: the new address gets a
 * confirmation link and the current one a notice; nothing changes until the link is confirmed.
 * Rust: `POST /api/v1/admin/users/{id}/email` (`setup:manage`), body `{ email }`.
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/users/${encodeURIComponent(id)}/email`,
    method: 'POST',
    bodyText: await req.text(),
  });
}
