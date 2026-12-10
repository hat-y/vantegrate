import { NextRequest, NextResponse } from 'next/server';
import { relayNavigation } from '../_relay';

/** BFF: POST /api/setup/navigation/apps -> Rust POST /api/v1/admin/navigation/apps. */
export function POST(request: NextRequest): Promise<NextResponse> {
  return relayNavigation(request, 'POST', '/apps');
}
