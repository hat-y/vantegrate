import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * BFF: GET /api/setup/email-mailboxes/{id}/messages. The latest mails of one mailbox with their
 * result (never the body or the files); Rust enforces the grant `tool.email-mailbox:execute`.
 */
export async function GET(_req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/email-mailboxes/${encodeURIComponent(id)}/messages`,
    method: 'GET',
  });
}
