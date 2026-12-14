import { NextResponse } from 'next/server';
import { requestOrigin } from '@/core/auth/requestOrigin';
import {
  MAX_PASSWORD_BYTES,
  PUBLIC_PASSWORD_MESSAGES as m,
  callBackend,
  fail,
  relayFailure,
} from '../_public';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/password/reset: BFF over `POST /api/v1/auth/password/reset` (S1, S2, S4).
 * Public: the link token in the body is the credential. Spends the link and sets the password.
 */
export async function POST(req: Request) {
  if (requestOrigin(req) === 'foreign') return fail(m.foreign, 403);
  let input: { token?: unknown; newPassword?: unknown };
  try {
    input = (await req.json()) as typeof input;
  } catch {
    return fail(m.badBody, 400);
  }
  const token = typeof input?.token === 'string' ? input.token : '';
  const newPassword = typeof input?.newPassword === 'string' ? input.newPassword : '';
  if (!token) return fail(m.invalid, 410, { code: 'LINK_INVALID' });
  if (!newPassword) return fail(m.missingPassword, 400);
  if (Buffer.byteLength(newPassword) > MAX_PASSWORD_BYTES) return fail(m.rejected, 400);
  const out = await callBackend(req, '/api/v1/auth/password/reset', {
    method: 'POST',
    body: { token, newPassword },
  });
  if (!out.ok) return out.response;
  if (out.upstream.status === 204 || out.upstream.status === 200) {
    return NextResponse.json({ success: true }, { headers: { 'Cache-Control': 'no-store' } });
  }
  return relayFailure(out.upstream);
}
