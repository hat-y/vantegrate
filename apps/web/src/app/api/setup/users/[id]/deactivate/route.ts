import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

/**
 * BFF: POST /api/setup/users/{id}/deactivate
 * An administrator deactivates a user of their tenant: they cannot log in and every session ends at once (user-admin S4). Rust: `POST /api/v1/admin/users/{id}/deactivate` (`setup:manage`).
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
    path: `/api/v1/admin/users/${encodeURIComponent(id)}/deactivate`,
    method: 'POST',
  });
}
