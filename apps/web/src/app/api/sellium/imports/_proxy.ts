import { NextRequest, NextResponse } from 'next/server';
import { authorizeCoreRequest } from '@/app/api/core/_shared';
import { proxyToBackend } from '@/core/lib/backend/proxy';

// The API gives a save or an undo up to 180 s; this waits a little longer than that.
const TIMEOUT_MS = 200_000;
// The API's own limit: a file of 10 MB plus the multipart framing.
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_UPLOAD_BYTES = MAX_FILE_BYTES + 64 * 1024;
const MAX_JSON_BYTES = 1024 * 1024;

const tooLarge = () =>
  NextResponse.json(
    {
      code: 'FILE_TOO_LARGE',
      message: 'El archivo pesa más de 10 MB. Partilo en varios más chicos y subilos de a uno. No se guardó nada.',
    },
    { status: 413 },
  );

/** `/api/sellium/imports[/…]` to the API: it takes the permission of every step itself. */
export async function proxyImports(req: NextRequest, segments: string[]) {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;
  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    return NextResponse.json({ error: 'Ruta inválida.' }, { status: 400 });
  }
  const path = ['/api/v1/sellium/imports', ...segments.map(encodeURIComponent)].join('/');
  const base = { source: req, path, method: req.method, cookieHeader: auth.cookieHeader, timeoutMs: TIMEOUT_MS };

  // The upload: byte for byte, boundary included.
  if (req.method === 'POST' && segments.length === 0) {
    if (Number(req.headers.get('content-length') ?? 0) > MAX_UPLOAD_BYTES) return tooLarge();
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (bytes.byteLength > MAX_UPLOAD_BYTES) return tooLarge();
    return proxyToBackend({ ...base, bodyBytes: bytes, bodyContentType: req.headers.get('content-type') ?? undefined });
  }

  const bodyText = req.method === 'GET' ? undefined : await req.text();
  if (bodyText && bodyText.length > MAX_JSON_BYTES) {
    return NextResponse.json({ message: 'El cambio es demasiado grande.' }, { status: 413 });
  }
  // The rows to correct are a file.
  return proxyToBackend({ ...base, bodyText, binary: req.method === 'GET' && segments[1] === 'problems' });
}
