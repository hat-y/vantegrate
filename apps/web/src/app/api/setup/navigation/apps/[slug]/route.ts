import { NextRequest, NextResponse } from 'next/server';
import { relayNavigation, seg } from '../../_relay';

type Ctx = { params: Promise<{ slug: string }> };

/** BFF: PATCH /api/setup/navigation/apps/[slug] -> Rust PATCH .../apps/{slug}. */
export async function PATCH(request: NextRequest, context: Ctx): Promise<NextResponse> {
  const { slug } = await context.params;
  return relayNavigation(request, 'PATCH', `/apps/${seg(slug)}`);
}
