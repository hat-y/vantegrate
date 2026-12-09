/**
 * PATCH /api/chat/display-name/[id] — relayed to PATCH /api/chat/conversations/{id}/display-name (T61). Body {displayName}.
 */

import { chatProxy } from '../../_proxy';

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(
    req,
    `/api/chat/conversations/${encodeURIComponent(id)}/display-name`,
    'PATCH',
  );
}
