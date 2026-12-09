/**
 * POST /api/chat/rating/[id] — relayed to POST /api/chat/conversations/{id}/rating (T61). Body {rating: 1..5, comment?}.
 */

import { chatProxy } from '../../_proxy';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(
    req,
    `/api/chat/conversations/${encodeURIComponent(id)}/rating`,
    'POST',
  );
}
