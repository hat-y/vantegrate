import { NextRequest, NextResponse } from 'next/server';
import { streamBackend } from '@/app/api/ai/streamBackend';
import { authorizeSetupAdmin, proxyToBack } from '../../_shared';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ path: string[] }> };

const UPSTREAM = '/api/v1/admin/vantios';

/**
 * BFF: `/api/setup/vantios/*` over `/api/v1/admin/vantios/*` (Setup > VantiOS, `setup:manage`).
 * Only the routes the Setup screens use are relayed; anything else is a 404 here, so this proxy
 * never widens what the backend exposes. The session and `setup:manage` are checked first
 * (`authorizeSetupAdmin`, fail-closed); Rust enforces them again.
 */
const ROUTES: { method: string; pattern: RegExp }[] = [
  { method: 'GET', pattern: /^settings$/ },
  { method: 'PUT', pattern: /^settings$/ },
  { method: 'GET', pattern: /^models$/ },
  { method: 'GET', pattern: /^models-settings$/ },
  { method: 'PUT', pattern: /^models-settings$/ },
  // The models of one app (S13): Setup of Arconte and of Sellium.
  { method: 'GET', pattern: /^apps\/(arconte|sellium)\/models$/ },
  { method: 'PUT', pattern: /^apps\/(arconte|sellium)\/models$/ },
  { method: 'DELETE', pattern: /^apps\/(arconte|sellium)\/models$/ },
  { method: 'GET', pattern: /^usage$/ },
  { method: 'GET', pattern: /^actions$/ },
  { method: 'GET', pattern: /^profile$/ },
  { method: 'PUT', pattern: /^draft$/ },
  { method: 'GET', pattern: /^draft\/diff$/ },
  { method: 'POST', pattern: /^draft\/review$/ },
  { method: 'POST', pattern: /^publish$/ },
  { method: 'GET', pattern: /^versions$/ },
  { method: 'GET', pattern: /^versions\/\d+$/ },
  { method: 'POST', pattern: /^versions\/\d+\/restore$/ },
  { method: 'POST', pattern: /^playground$/ },
  // Conversations for diagnosis (S27, S30): the list with its filters, one conversation and its text export.
  { method: 'GET', pattern: /^conversations$/ },
  // Who wrote each day of this month, for the summaries.
  { method: 'GET', pattern: /^conversations\/month$/ },
  { method: 'GET', pattern: /^conversations\/[0-9a-fA-F-]{36}$/ },
  { method: 'GET', pattern: /^conversations\/[0-9a-fA-F-]{36}\/export$/ },
];

async function relay(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const { path } = await ctx.params;
  const tail = (path ?? []).join('/');
  const known = ROUTES.filter((r) => r.pattern.test(tail));
  if (known.length === 0) {
    return NextResponse.json({ error: 'No encontrado.' }, { status: 404 });
  }
  if (!known.some((r) => r.method === req.method)) {
    return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
  }
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;

  const bodyText = req.method === 'GET' ? undefined : await req.text();

  if (tail === 'playground') return streamPlayground(req, auth.cookieHeader, bodyText ?? '');

  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: `${UPSTREAM}/${tail}`,
    method: req.method,
    bodyText,
    // Only the conversations list has a query string (filters, sort, page).
    search: tail === 'conversations' ? new URL(req.url).search : '',
    binary: tail.endsWith('/export'),
  });
}

/** SSE answer of "Probar borrador": the upstream body is piped through without buffering. */
async function streamPlayground(
  req: NextRequest,
  cookieHeader: string,
  body: string,
): Promise<NextResponse> {
  let raw: Response;
  try {
    raw = await streamBackend(req, `${UPSTREAM}/playground`, {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
      body,
      signal: req.signal,
    });
  } catch {
    if (req.signal.aborted) return new NextResponse(null, { status: 499 });
    return NextResponse.json({ error: 'No se pudo contactar al backend.' }, { status: 502 });
  }
  const type = raw.headers.get('content-type') ?? 'application/json';
  const out = new Headers({ 'Cache-Control': 'no-store', 'Content-Type': type });
  if (type.startsWith('text/event-stream')) out.set('X-Accel-Buffering', 'no');
  return new NextResponse(raw.body, { status: raw.status, headers: out });
}

export const GET = relay;
export const POST = relay;
export const PUT = relay;
export const DELETE = relay;
