import { NextRequest, NextResponse } from 'next/server';
import { relayNavigation } from '../../_relay';

/** BFF: PUT /api/setup/navigation/apps/order -> Rust PUT .../apps/order (full slug list). */
export function PUT(request: NextRequest): Promise<NextResponse> {
  return relayNavigation(request, 'PUT', '/apps/order');
}
