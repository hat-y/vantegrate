import { NextResponse } from 'next/server';
import { relayMine } from '../_relay';

export const dynamic = 'force-dynamic';

const PATH = '/api/v1/me/email-change';
/** The `detail` of the API's 401 for a wrong current password (ADR-0001 D68). */
const WRONG_PASSWORD_DETAIL = 'Invalid credentials';
const WRONG_PASSWORD = { error: 'La contraseña actual no es correcta.', code: 'WRONG_CURRENT_PASSWORD' };

/** The pending change of one's own email, or `null`. */
export async function GET(req: Request) {
  return relayMine(req, PATH);
}

/** Cancels it. */
export async function DELETE(req: Request) {
  return relayMine(req, PATH);
}

/**
 * Asks for it, with the current password. A wrong password is also a 401: it must not be taken for
 * an expired session (replaying it would spend the failure budget twice and close the session).
 */
export async function POST(req: Request) {
  let wrong = false;
  const res = await relayMine(req, PATH, {
    bodyText: await req.text(),
    refuses401: async (answer) => {
      const body = (await answer.json().catch(() => null)) as { detail?: unknown } | null;
      wrong = body?.detail === WRONG_PASSWORD_DETAIL;
      return wrong;
    },
  });
  if (res.status !== 401 || !wrong) return res;
  const out = NextResponse.json(WRONG_PASSWORD, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  for (const cookie of res.cookies.getAll()) out.cookies.set(cookie);
  return out;
}
