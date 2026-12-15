import { NextResponse } from 'next/server';
import { requestOrigin } from '@/core/auth/requestOrigin';
import { PUBLIC_PASSWORD_MESSAGES as m, callBackend, fail, relayFailure } from '../../password/_public';

export const dynamic = 'force-dynamic';

const IN_USE = 'Ese correo ya lo usa otra persona de la organización.';

/**
 * POST /api/auth/email-change/confirm: BFF over `POST /api/v1/auth/email-change/confirm`
 * (user-admin S2). Public: the link token in the body is the credential. Spends the link, replaces
 * the email and closes the person's sessions; 409 `EMAIL_IN_USE` when somebody took the address.
 */
export async function POST(req: Request) {
  if (requestOrigin(req) === 'foreign') return fail(m.foreign, 403);
  let input: { token?: unknown };
  try {
    input = (await req.json()) as typeof input;
  } catch {
    return fail(m.badBody, 400);
  }
  const token = typeof input?.token === 'string' ? input.token : '';
  if (!token) return fail(m.invalid, 410, { code: 'LINK_INVALID' });
  const out = await callBackend(req, '/api/v1/auth/email-change/confirm', {
    method: 'POST',
    body: { token },
  });
  if (!out.ok) return out.response;
  if (out.upstream.status === 204 || out.upstream.status === 200) {
    return NextResponse.json({ success: true }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (out.upstream.status === 409 && out.upstream.code === 'EMAIL_IN_USE') {
    return fail(IN_USE, 409, { code: 'EMAIL_IN_USE' });
  }
  return relayFailure(out.upstream);
}
