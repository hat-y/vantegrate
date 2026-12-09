/**
 * GET /api/chat/conversations/[id] — one conversation (D63), so the thread
 * does not search the list page.
 */

import { chatProxy } from '../../_proxy';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(req, `/api/chat/conversations/${encodeURIComponent(id)}`, 'GET');
}
