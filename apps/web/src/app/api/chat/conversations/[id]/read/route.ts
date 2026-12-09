/**
 * POST /api/chat/conversations/[id]/read — move the caller read marker (`{upTo}`, T61).
 */

import { chatProxy } from '../../../_proxy';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(
    req,
    `/api/chat/conversations/${encodeURIComponent(id)}/read`,
    'POST',
  );
}
