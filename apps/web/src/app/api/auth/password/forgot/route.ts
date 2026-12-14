import { NextResponse } from 'next/server';
import { requestOrigin } from '@/core/auth/requestOrigin';
import {
  MAX_EMAIL_BYTES,
  PUBLIC_PASSWORD_MESSAGES as m,
  callBackend,
  fail,
  relayFailure,
} from '../_public';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/password/forgot: BFF over `POST /api/v1/auth/password/forgot` (S2). Public.
 * Success is always `202 {ok: true}` whether or not the email belongs to a user; the only other
 * answers are 429 (with `Retry-After`) and infrastructure errors.
 */
export async function POST(req: Request) {
  if (requestOrigin(req) === 'foreign') return fail(m.foreign, 403);
  let input: { email?: unknown };
  try {
    input = (await req.json()) as typeof input;
  } catch {
    return fail(m.badBody, 400);
  }
  const email = typeof input?.email === 'string' ? input.email.trim() : '';
  if (!email) return fail(m.missingEmail, 400);
  // Too long to be an address: answer like any other request, without bothering the backend.
  if (Buffer.byteLength(email) > MAX_EMAIL_BYTES) {
    return NextResponse.json({ ok: true }, { status: 202, headers: { 'Cache-Control': 'no-store' } });
  }
  const out = await callBackend(req, '/api/v1/auth/password/forgot', {
    method: 'POST',
    body: { email },
  });
  if (!out.ok) return out.response;
  if (out.upstream.status === 202 || out.upstream.status === 200) {
    return NextResponse.json({ ok: true }, { status: 202, headers: { 'Cache-Control': 'no-store' } });
  }
  return relayFailure(out.upstream);
}
