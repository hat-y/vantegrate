import { NextRequest, NextResponse } from 'next/server';
import { relayNavigation, seg } from '../../../_relay';

type Ctx = { params: Promise<{ slug: string }> };

/** BFF: POST /api/setup/navigation/apps/[slug]/tabs -> Rust POST .../apps/{slug}/tabs. */
export async function POST(request: NextRequest, context: Ctx): Promise<NextResponse> {
  const { slug } = await context.params;
  return relayNavigation(request, 'POST', `/apps/${seg(slug)}/tabs`);
}
