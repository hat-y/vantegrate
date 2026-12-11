/**
 * GET /api/chat/customer/[id] — relayed to GET /api/chat/conversations/{id}/customer.
 */

import { chatProxy } from '../../_proxy';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(
    req,
    `/api/chat/conversations/${encodeURIComponent(id)}/customer`,
    'GET',
  );
}
