/** GET /api/version — the build that is serving, for a tab to know whether it is behind. */
import { buildId } from '@/core/version/buildId';

export const dynamic = 'force-dynamic';

export function GET() {
  return Response.json({ id: buildId() }, { headers: { 'cache-control': 'no-store' } });
}
