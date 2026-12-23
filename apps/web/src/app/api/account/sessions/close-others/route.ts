import { relayMine } from '../../_relay';

export const dynamic = 'force-dynamic';

/** POST /api/account/sessions/close-others: every session but this one. */
export async function POST(req: Request) {
  return relayMine(req, '/api/v1/me/sessions/close-others', { withRefresh: true });
}
