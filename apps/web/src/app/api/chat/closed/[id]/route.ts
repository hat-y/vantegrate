/**
 * PATCH /api/chat/closed/[id] — relayed to PATCH /api/chat/conversations/{id}/closed.
 * Body {isClosed}.
 */

import { chatProxy } from '../../_proxy';

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(
    req,
    `/api/chat/conversations/${encodeURIComponent(id)}/closed`,
    'PATCH',
  );
}
