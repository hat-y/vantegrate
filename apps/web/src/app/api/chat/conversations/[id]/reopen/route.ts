/**
 * POST /api/chat/conversations/[id]/reopen — reopens a closed conversation (tool chat-console-close); answers the conversation.
 */

import { chatProxy } from '../../../_proxy';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(
    req,
    `/api/chat/conversations/${encodeURIComponent(id)}/reopen`,
    'POST',
  );
}
