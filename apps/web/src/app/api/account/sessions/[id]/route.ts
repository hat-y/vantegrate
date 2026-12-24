import { relayMine } from '../../_relay';

export const dynamic = 'force-dynamic';

/** DELETE /api/account/sessions/{id}: closes one; closing the current one also drops the cookies. */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return relayMine(req, `/api/v1/me/sessions/${encodeURIComponent(id)}`, { withRefresh: true });
}
