import { NextRequest, NextResponse } from 'next/server';
import { proxyToBackend } from '@/core/lib/backend/proxy';

/** 5 MiB of photo plus the multipart framing; the API checks the file itself. */
const MAX_BYTES = 5 * 1024 * 1024 + 64 * 1024;
const TOO_LARGE = { code: 'PAYLOAD_TOO_LARGE', error: 'La foto no puede superar los 5 MB.' };

/** The body, or `null` as soon as it passes `max`: a request may not say its length. */
export async function readUpTo(req: NextRequest, max: number): Promise<Uint8Array | null> {
  const reader = req.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return all;
}

/** Relays the upload of a photo byte for byte, or its removal. */
export async function relayPhoto(req: NextRequest, path: string, cookieHeader: string): Promise<NextResponse> {
  let bytes: Uint8Array | undefined;
  if (req.method === 'PUT') {
    if (Number.parseInt(req.headers.get('content-length') ?? '', 10) > MAX_BYTES) {
      return NextResponse.json(TOO_LARGE, { status: 413 });
    }
    const read = await readUpTo(req, MAX_BYTES);
    if (!read) return NextResponse.json(TOO_LARGE, { status: 413 });
    bytes = read;
  }
  return proxyToBackend({
    source: req,
    path,
    method: req.method,
    ...(bytes ? { bodyBytes: bytes, bodyContentType: req.headers.get('content-type') ?? 'multipart/form-data' } : { bodyText: '' }),
    cookieHeader,
    search: '',
    messages: {
      timeout: 'El servidor no respondió a tiempo. Intentá de nuevo.',
      unreachable: 'No se pudo contactar el servidor. Intentá de nuevo.',
    },
  });
}
