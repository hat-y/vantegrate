import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../_shared';

export const dynamic = 'force-dynamic';

/**
 * BFF: GET / POST /api/setup/email-mailboxes. Relays the mailboxes of the organization of
 * `/api/v1/admin/email-mailboxes`; Rust enforces the grant `tool.email-mailbox:execute` and
 * validates the body. Nothing is logged here.
 */
export async function GET(): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/v1/admin/email-mailboxes',
    method: 'GET',
  });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: '/api/v1/admin/email-mailboxes',
    method: 'POST',
    bodyText: await req.text(),
  });
}
