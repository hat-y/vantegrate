/**
 * PUT /api/chat/hitl/[id] — relayed to PUT /api/chat/conversations/{id}/human-in-the-loop (T61). Body {isHumanInTheLoop, unassign?}.
 */

import { chatProxy } from '../../_proxy';

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(
    req,
    `/api/chat/conversations/${encodeURIComponent(id)}/human-in-the-loop`,
    'PUT',
  );
}
