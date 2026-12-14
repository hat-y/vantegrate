import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

/**
 * BFF: POST /api/setup/users/{id}/password-link
 * Emails the user an invitation (never set a password) or recovery link. Rust:
 * `POST /api/v1/admin/users/{id}/password-link` (`setup:manage`). The admin never sees the link.
 */
export async function POST(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/users/${encodeURIComponent(id)}/password-link`,
    method: 'POST',
  });
}
