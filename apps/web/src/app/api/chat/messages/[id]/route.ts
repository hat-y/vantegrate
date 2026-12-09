/**
 * POST /api/chat/messages/[id] — operator send, relayed to POST /api/chat/conversations/{id}/messages (T61). Body {text, sentDate?}; 201 + ChatMessageDto.
 */

import { chatProxy } from '../../_proxy';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(
    req,
    `/api/chat/conversations/${encodeURIComponent(id)}/messages`,
    'POST',
  );
}
