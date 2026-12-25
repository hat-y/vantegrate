import type { NextRequest } from 'next/server';
import { handleOrderAction } from '../../../_actions';

export const dynamic = 'force-dynamic';

/** POST /api/orders/:id/actions/:action — confirm|ship|deliver|cancel|rollback|add-item|remove-item|set-qty. */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string; action: string }> },
) {
  const { id, action } = await ctx.params;
  return handleOrderAction(req, id, action);
}
