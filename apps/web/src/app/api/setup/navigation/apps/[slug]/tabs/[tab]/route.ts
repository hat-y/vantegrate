import { NextRequest, NextResponse } from 'next/server';
import { relayNavigation, seg } from '../../../../_relay';

type Ctx = { params: Promise<{ slug: string; tab: string }> };

/** BFF: PATCH /api/setup/navigation/apps/[slug]/tabs/[tab] -> Rust PATCH .../tabs/{tab}. */
export async function PATCH(request: NextRequest, context: Ctx): Promise<NextResponse> {
  const { slug, tab } = await context.params;
  return relayNavigation(request, 'PATCH', `/apps/${seg(slug)}/tabs/${seg(tab)}`);
}
