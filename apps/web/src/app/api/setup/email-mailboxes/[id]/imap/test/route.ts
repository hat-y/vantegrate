import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../../../_shared';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * BFF: POST /api/setup/email-mailboxes/{id}/imap/test. «Probar conexión» with the saved
 * configuration: reads nothing and changes nothing in the client's mailbox. Rust enforces the
 * grant `tool.email-mailbox:execute`.
 */
export async function POST(_req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `/api/v1/admin/email-mailboxes/${encodeURIComponent(id)}/imap/test`,
    method: 'POST',
  });
}
