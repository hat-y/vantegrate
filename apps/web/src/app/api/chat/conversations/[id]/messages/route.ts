/**
 * GET /api/chat/conversations/[id]/messages — message page (limit, cursor, since, order) relayed as is (T61); the thread polls it.
 */

import { chatProxy } from '../../../_proxy';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(
    req,
    `/api/chat/conversations/${encodeURIComponent(id)}/messages`,
    'GET',
  );
}
