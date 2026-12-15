import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../../_shared';

/**
 * BFF: POST /api/setup/users/{id}/sessions/revoke
 * An administrator closes every session of a user without deactivating them (user-admin S5). Rust: `POST /api/v1/admin/users/{id}/sessions/revoke` (`setup:manage`).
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
    path: `/api/v1/admin/users/${encodeURIComponent(id)}/sessions/revoke`,
    method: 'POST',
  });
}
