import { NextRequest, NextResponse } from 'next/server';
import { authorizeCoreRequest } from '@/app/api/core/_shared';
import { adaptProblemResponse } from '@/core/lib/backend/problem';
import { streamBackend } from '../streamBackend';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ path: string[] }> };

/**
 * BFF over `/api/v1/ai/*`. The upstream body is piped through without buffering so an SSE run
 * reaches the browser token by token; when the browser goes away (`req.signal`) the upstream
 * request is aborted, which is what cancels the model call in the backend.
 */
async function relay(req: NextRequest, path: string[], method: string) {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;
  const tail = path.map((s) => encodeURIComponent(s)).join('/');
  const headers: Record<string, string> = { Cookie: auth.cookieHeader };
  const last = req.headers.get('last-event-id');
  if (last) headers['Last-Event-ID'] = last;
  // A file or voice-note upload is multipart bytes: forwarded as they came, with their boundary (a text read
  // would corrupt them). Everything else is JSON text.
  const contentType = req.headers.get('content-type') ?? '';
  const upload =
    method === 'POST' &&
    (isAttachmentUpload(path) || isVoiceUpload(path)) &&
    contentType.startsWith('multipart/form-data');
  const body =
    method === 'GET'
      ? undefined
      : upload
        ? new Uint8Array(await req.arrayBuffer())
        : await req.text();
  if (upload) headers['Content-Type'] = contentType;
  else if (body) headers['Content-Type'] = 'application/json';
  let raw: Response;
  try {
    raw = await streamBackend(req, `/api/v1/ai/${tail}${new URL(req.url).search}`, {
      method,
      headers,
      body,
      signal: req.signal,
    });
  } catch (err) {
    if (req.signal.aborted) return new NextResponse(null, { status: 499 });
    console.error('[ai] backend unreachable', err);
    const error = 'No se pudo contactar el servidor. Intentá de nuevo.';
    return NextResponse.json({ error, message: error, detail: error }, { status: 502 });
  }
  // Only failures are read: a successful answer keeps streaming untouched.
  if (raw.status >= 400) raw = await adaptProblemResponse(raw);
  const type = raw.headers.get('content-type') ?? 'application/json';
  const out = new Headers({
    'Cache-Control': 'no-store',
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
  });
  const disposition = raw.headers.get('content-disposition');
  if (disposition) out.set('Content-Disposition', disposition);
  const retryAfter = raw.headers.get('retry-after');
  if (retryAfter) out.set('Retry-After', retryAfter);
  const run = raw.headers.get('x-run-id');
  if (run) out.set('x-run-id', run);
  if (type.startsWith('text/event-stream')) out.set('X-Accel-Buffering', 'no');
  return new NextResponse(raw.body, { status: raw.status, headers: out });
}

/** `threads/:id/attachments`: the one route that carries a file (S8 of vantios-knowledge). */
function isAttachmentUpload(path: string[]): boolean {
  return path.length === 3 && path[0] === 'threads' && path[2] === 'attachments';
}

/** `threads/:id/voice`: a voice note to transcribe (S8 of vantios-knowledge); the audio is not kept. */
function isVoiceUpload(path: string[]): boolean {
  return path.length === 3 && path[0] === 'threads' && path[2] === 'voice';
}

/** `attachments/:id`: a person's own file; unsent ones can be removed with DELETE. */
function isAttachment(path: string[]): boolean {
  return path.length === 2 && path[0] === 'attachments' && path[1] !== 'config';
}

/** `saved/:id`: a user's own saved artifact in VantiOS. */
function isSavedArtifact(path: string[]): boolean {
  return path.length === 2 && path[0] === 'saved';
}

export async function GET(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  return relay(req, path ?? [], 'GET');
}

/**
 * The only non-GET/POST routes of `/api/v1/ai` (S17): rename one conversation, delete one and delete
 * the whole history. Anything else answers 405 here instead of reaching the backend.
 */
function manageable(method: 'PATCH' | 'DELETE', path: string[]): boolean {
  if (method === 'DELETE' && (isFeedback(path) || isAttachment(path) || isSavedArtifact(path))) {
    return true;
  }
  if (path[0] !== 'threads') return false;
  if (method === 'PATCH') return path.length === 2;
  return path.length === 1 || path.length === 2;
}

/** `messages/:id/feedback`: the author's 👍/👎 on one answer (S28), written with PUT and withdrawn with DELETE. */
function isFeedback(path: string[]): boolean {
  return path.length === 3 && path[0] === 'messages' && path[2] === 'feedback';
}

function notAllowed(allow: string) {
  return new NextResponse(null, { status: 405, headers: { Allow: allow, 'Cache-Control': 'no-store' } });
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  if (!manageable('PATCH', path ?? [])) return notAllowed('GET, POST');
  return relay(req, path ?? [], 'PATCH');
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  if (!manageable('DELETE', path ?? [])) return notAllowed('GET, POST');
  return relay(req, path ?? [], 'DELETE');
}

export async function PUT(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  if (!isFeedback(path ?? [])) return notAllowed('GET, POST');
  return relay(req, path ?? [], 'PUT');
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  return relay(req, path ?? [], 'POST');
}
