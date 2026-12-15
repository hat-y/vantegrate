import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

/**
 * BFF: GET /api/setup/users/{id}/invitation
 * Where the user's invitation stands (`pending` | `sent` | `accepted`). Rust:
 * `GET /api/v1/admin/users/{id}/invitation` (`setup:manage`).
 */
export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/users/${encodeURIComponent(id)}/invitation`,
    method: 'GET',
  });
}
