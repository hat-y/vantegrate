import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * BFF: PUT /api/setup/email-mailboxes/{id}/imap. Turns the direct IMAP reading of a mailbox on or
 * off. The body carries the KEY of a credential, never a secret; Rust enforces the grant
 * `tool.email-mailbox:execute` and validates the body. The id is encoded so it cannot escape the route.
 */
export async function PUT(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/email-mailboxes/${encodeURIComponent(id)}/imap`,
    method: 'PUT',
    bodyText: await req.text(),
  });
}
