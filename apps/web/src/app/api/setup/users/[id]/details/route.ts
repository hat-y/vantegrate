import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

/**
 * BFF: PATCH /api/setup/users/{id}/details (S13).
 * An administrator writes the name, job title and phone of a person of their tenant. Rust:
 * `PATCH /api/v1/admin/users/{id}/details` (`setup:manage`).
 */
export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/users/${encodeURIComponent(id)}/details`,
    method: 'PATCH',
    bodyText: await req.text(),
  });
}
