import { NextResponse } from 'next/server';
import { relayNavigation } from './_relay';

export const dynamic = 'force-dynamic';

/** BFF: GET /api/setup/navigation -> Rust GET /api/v1/admin/navigation (apps + tabs, inactive included). */
export function GET(): Promise<NextResponse> {
  return relayNavigation(null, 'GET', '');
}
