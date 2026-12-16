import { NextRequest, NextResponse } from 'next/server';
import { proxyToBackend } from '@/core/lib/backend/proxy';
import { authorizeSetupAdmin, proxyToBack } from '../../../_shared';

export const dynamic = 'force-dynamic';

const UPSTREAM = '/api/v1/admin/settings/company/logo';
// Mirrors `COMPANY_LOGO_BODY_LIMIT` in `vantegrate-core-types` (2 MiB + multipart framing).
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 + 64 * 1024;
const TOO_LARGE = {
  code: 'PAYLOAD_TOO_LARGE',
  error: 'El logo no puede superar los 2 MB.',
};

/**
 * BFF: /api/setup/settings/company/logo
 * Relays multipart logo uploads byte-for-byte and logo deletions to the Rust backend.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;

  const declared = Number.parseInt(req.headers.get('Content-Length') ?? '', 10);
  if (declared > MAX_UPLOAD_BYTES) {
    return NextResponse.json(TOO_LARGE, { status: 413 });
  }
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    return NextResponse.json(TOO_LARGE, { status: 413 });
  }

  return proxyToBackend({
    source: req,
    path: UPSTREAM,
    method: 'POST',
    bodyBytes: bytes,
    bodyContentType: req.headers.get('Content-Type') ?? 'multipart/form-data',
    cookieHeader: auth.cookieHeader,
    timeoutMs: 30_000,
    messages: {
      timeout: 'El servidor no respondió a tiempo al subir el logo. Intentá de nuevo.',
      unreachable: 'No se pudo contactar el servidor. Intentá de nuevo.',
    },
  });
}

export async function DELETE(): Promise<NextResponse> {
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;
  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: UPSTREAM,
    method: 'DELETE',
  });
}
