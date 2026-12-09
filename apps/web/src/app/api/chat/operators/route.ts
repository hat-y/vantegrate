/**
 * GET /api/chat/operators — people a conversation can be assigned to plus the
 * caller's id (`{operators, currentUserId}`, D63).
 */

import { chatProxy } from '../_proxy';

export async function GET(req: Request) {
  return chatProxy(req, '/api/chat/operators', 'GET');
}
