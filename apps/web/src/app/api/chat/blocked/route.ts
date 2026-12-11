/**
 * GET /api/chat/blocked — relayed to GET /api/chat/blocked.
 */

import { chatProxy } from '../_proxy';

export async function GET(req: Request) {
  return chatProxy(req, '/api/chat/blocked', 'GET');
}
