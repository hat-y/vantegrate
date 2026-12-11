/**
 * GET/POST /api/chat/block/[id] — relayed to /api/chat/conversations/{id}/block.
 */

import { chatProxy } from '../../_proxy';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(
    req,
    `/api/chat/conversations/${encodeURIComponent(id)}/block`,
    'GET',
  );
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(
    req,
    `/api/chat/conversations/${encodeURIComponent(id)}/block`,
    'POST',
  );
}
