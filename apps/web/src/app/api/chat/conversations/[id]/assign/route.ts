/**
 * POST /api/chat/conversations/[id]/assign — assign (or clear with `userId: null`) the conversation (T61).
 */

import { chatProxy } from '../../../_proxy';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(
    req,
    `/api/chat/conversations/${encodeURIComponent(id)}/assign`,
    'POST',
  );
}
