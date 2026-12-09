/**
 * GET /api/chat/conversations — page of conversations for the compact console
 * (T61: `limit`, `cursor`, `assigned_to`, `unassigned`, `unread`, `needs_human`,
 * `is_hitl`, `is_closed`, `folder`, `search` are forwarded as they come).
 */

import { chatProxy } from '../_proxy';

export async function GET(req: Request) {
  return chatProxy(req, '/api/chat/conversations', 'GET');
}
