/**
 * POST /api/chat/blocked/[id]/unblock — relayed to POST /api/chat/blocked/{id}/unblock.
 */

import { chatProxy } from '../../../_proxy';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(req, `/api/chat/blocked/${encodeURIComponent(id)}/unblock`, 'POST');
}
