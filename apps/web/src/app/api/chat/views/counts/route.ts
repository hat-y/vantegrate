/** GET /api/chat/views/counts — view bar counts of the caller (T61). */

import { chatProxy } from '../../_proxy';

export async function GET(req: Request) {
  return chatProxy(req, '/api/chat/views/counts', 'GET');
}
