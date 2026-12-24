import { NextRequest, NextResponse } from 'next/server';
import { authorizeSetupAdmin, proxyToBack } from '../../_shared';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ path?: string[] }> };

const UPSTREAM = '/api/v1/admin/ai-usage';
const ROUTES: { methods: string[]; pattern: RegExp }[] = [
  { methods: ['GET'], pattern: /^$/ },
  { methods: ['PUT', 'DELETE'], pattern: /^caps\/(general|arconte|sellium|vantios)$/ },
];
const APPS = ['arconte', 'sellium', 'vantios'];

/**
 * BFF: `/api/setup/ai-usage/*` over `/api/v1/admin/ai-usage/*` (the AI spend and the monthly caps).
 * Only what Setup uses is relayed. The session and `setup:manage` are checked first; Rust enforces
 * who may see and who may change.
 */
async function relay(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const { path } = await ctx.params;
  const tail = (path ?? []).join('/');
  const known = ROUTES.find((r) => r.pattern.test(tail));
  if (!known) return NextResponse.json({ error: 'No encontrado.' }, { status: 404 });
  if (!known.methods.includes(req.method)) {
    return NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });
  }
  const app = tail === '' ? new URL(req.url).searchParams.get('app') : null;
  if (app !== null && !APPS.includes(app)) return NextResponse.json({ error: 'No encontrado.' }, { status: 404 });
  const auth = await authorizeSetupAdmin();
  if (!auth.ok) return auth.response;

  return proxyToBack({
    cookieHeader: auth.cookieHeader,
    path: tail ? `${UPSTREAM}/${tail}` : UPSTREAM,
    method: req.method,
    bodyText: req.method === 'PUT' ? await req.text() : undefined,
    search: app ? `?app=${app}` : '',
  });
}

export const GET = relay;
export const PUT = relay;
export const DELETE = relay;
