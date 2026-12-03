/**
 * Auth for chat folder admin BFF routes.
 *
 * Back folder CRUD is `requireAdmin` (`/api/chat/folders/admin`). Match
 * that here with the session JWT — do not fail-open a missing
 * `chat:manage_folders` grant while `/me` loads.
 */

import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { hasAdminClaims, verifyToken } from '@/core/auth/jwt';

export async function requireManageFolders() {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get('vantegrate_session')?.value;
  if (!sessionToken) {
    return {
      error: NextResponse.json({ error: 'No autorizado.' }, { status: 401 }),
    };
  }
  const decoded = verifyToken(sessionToken);
  if (!decoded) {
    return {
      error: NextResponse.json({ error: 'Token inválido.' }, { status: 401 }),
    };
  }
  if (!hasAdminClaims(decoded)) {
    return {
      error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    };
  }

  return {
    ok: true as const,
    cookieHeader: `vantegrate_session=${sessionToken}`,
  };
}
