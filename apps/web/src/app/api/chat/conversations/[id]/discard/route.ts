/**
 * POST /api/chat/conversations/[id]/discard — clears the pending request for a person without taking control (tool chat-console-dismiss); answers the conversation.
 */

import { chatProxy } from '../../../_proxy';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(
    req,
    `/api/chat/conversations/${encodeURIComponent(id)}/discard`,
    'POST',
  );
}
