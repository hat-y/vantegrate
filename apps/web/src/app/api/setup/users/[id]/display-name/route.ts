import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

/**
 * BFF: PUT /api/setup/users/{id}/display-name (user-profile S2).
 * An administrator renames a user of their tenant. Rust:
 * `PUT /api/v1/admin/users/{id}/display-name` (`setup:manage`).
 */
export async function PUT(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/users/${encodeURIComponent(id)}/display-name`,
    method: 'PUT',
    bodyText: await req.text(),
  });
}
