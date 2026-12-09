/**
 * POST /api/chat/conversations/[id]/summarize — AI summary (T65, ADR-0001 D60). The provider call can be slow; the backend answers 503/502/504 problem+json, relayed as the legacy shape.
 */

import { chatProxy } from '../../../_proxy';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  return chatProxy(
    req,
    `/api/chat/conversations/${encodeURIComponent(id)}/summarize`,
    'POST',
  );
}
