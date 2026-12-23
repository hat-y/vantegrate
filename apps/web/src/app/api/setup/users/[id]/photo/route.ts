import { NextRequest, NextResponse } from 'next/server';
import { relayPhoto } from '@/app/api/account/photo/_relay';
import { authorizeSetupAdmin } from '../../../_shared';

export const dynamic = 'force-dynamic';

/**
 * BFF: PUT/DELETE /api/setup/users/{id}/photo, over `/api/v1/admin/users/{id}/photo`. The API also
 * asks for `tool.user-photos:execute`.
 */
async function handle(req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  return relayPhoto(req, `/api/v1/admin/users/${encodeURIComponent(id)}/photo`, auth.cookieHeader);
}

export { handle as PUT, handle as DELETE };
