import { NextRequest, NextResponse } from 'next/server';
import { relayNavigation, seg } from '../../../../_relay';

type Ctx = { params: Promise<{ slug: string }> };

/** BFF: PUT /api/setup/navigation/apps/[slug]/tabs/order -> Rust PUT .../tabs/order (full slug list). */
export async function PUT(request: NextRequest, context: Ctx): Promise<NextResponse> {
  const { slug } = await context.params;
  return relayNavigation(request, 'PUT', `/apps/${seg(slug)}/tabs/order`);
}
