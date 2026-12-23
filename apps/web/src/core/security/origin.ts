import { NextResponse } from 'next/server';
import { requestOrigin } from '@/core/auth/requestOrigin';
import { CSP_REPORT_PATH } from './csp';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** Browsers send violation reports with any origin, `null` included; the endpoint only logs. */
const EXEMPT = new Set([CSP_REPORT_PATH]);
const FOREIGN = 'Solicitud no permitida desde otro origen.';

/**
 * A change asked for by another site is refused. `unknown` (no browser headers: servers, CLI) is
 * not a CSRF vector and goes on; routes that are stricter keep their own check.
 */
export function refuseForeignChange(req: Request, pathname: string): NextResponse | null {
  if (!MUTATING.has(req.method) || EXEMPT.has(pathname)) return null;
  if (requestOrigin(req) !== 'foreign') return null;
  return NextResponse.json(
    { statusCode: 403, error: FOREIGN, message: FOREIGN },
    { status: 403, headers: { 'Cache-Control': 'no-store' } },
  );
}
