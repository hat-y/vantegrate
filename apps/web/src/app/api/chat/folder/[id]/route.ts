/**
 * PATCH /api/chat/folder/[id] — relayed to PATCH /api/chat/conversations/{id}/folder (T61). Body {folderId: uuid | null}.
 */

import { chatProxy } from '../../_proxy';

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(
    req,
    `/api/chat/conversations/${encodeURIComponent(id)}/folder`,
    'PATCH',
  );
}
