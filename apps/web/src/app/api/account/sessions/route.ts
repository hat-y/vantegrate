import { relayMine } from '../_relay';

export const dynamic = 'force-dynamic';

/** GET /api/account/sessions: where one's account is open; the refresh cookie marks the current one. */
export async function GET(req: Request) {
  return relayMine(req, '/api/v1/me/sessions', { withRefresh: true });
}
