import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

/**
 * BFF: POST /api/setup/users/{id}/reactivate
 * An administrator reactivates a user: they log in again with the same password (user-admin S4). Rust: `POST /api/v1/admin/users/{id}/reactivate` (`setup:manage`).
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
    path: `/api/v1/admin/users/${encodeURIComponent(id)}/reactivate`,
    method: 'POST',
  });
}
