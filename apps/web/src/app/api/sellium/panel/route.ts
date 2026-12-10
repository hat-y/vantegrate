/** GET /api/sellium/panel — real figures of the Sellium Panel (backend `/api/v1/sellium/panel`). */

import { NextResponse } from 'next/server';
import { authorizeCoreRequest } from '@/app/api/core/_shared';
import { proxyToBackend } from '@/core/lib/backend/proxy';

export async function GET(req: Request): Promise<NextResponse> {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;
  return proxyToBackend({
    source: req,
    path: '/api/v1/sellium/panel',
    method: 'GET',
    cookieHeader: auth.cookieHeader,
    timeoutMs: 30_000,
    messages: {
      timeout: 'El panel de Sellium no respondió a tiempo.',
      unreachable: 'No se pudo contactar al servidor.',
    },
  });
}
