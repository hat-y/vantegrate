import { relayMine } from '../../_relay';

export const dynamic = 'force-dynamic';

/** POST /api/account/email-change/resend: a new link to the same address. */
export async function POST(req: Request) {
  return relayMine(req, '/api/v1/me/email-change/resend');
}
