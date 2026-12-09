/** GET /api/chat/folders — active folders + counts (`unfiledCount`) of the inbox. */

import { chatProxy } from '../_proxy';

export async function GET(req: Request) {
  return chatProxy(req, '/api/chat/folders', 'GET');
}
