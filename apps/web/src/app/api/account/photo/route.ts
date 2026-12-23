import { NextRequest, NextResponse } from 'next/server';
import { authorizeCoreRequest } from '@/app/api/core/_shared';
import { relayPhoto } from './_relay';

export const dynamic = 'force-dynamic';

/** BFF: PUT/DELETE /api/account/photo, over `/api/v1/me/photo`: one's own photo, no grant. */
async function handle(req: NextRequest): Promise<NextResponse> {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;
  return relayPhoto(req, '/api/v1/me/photo', auth.cookieHeader);
}

export { handle as PUT, handle as DELETE };
