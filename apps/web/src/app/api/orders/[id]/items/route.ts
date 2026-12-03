import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';

export const dynamic = 'force-dynamic';

function upstreamBaseUrl(): string {
  const url =
    process.env.BACK_URL ??
    process.env.BRAVIK_BACK_URL ??
    process.env.BRAVIK_API_URL ??
    'http://localhost:3001';
  return url.replace(/\/$/, '');
}

async function sessionCookie(): Promise<string | null> {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get('vantegrate_session')?.value;
  if (!sessionToken) return null;
  if (!verifyToken(sessionToken)) return null;
  return `vantegrate_session=${sessionToken}`;
}

/** POST /api/orders/:id/items — add a product line (borrador). */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const cookieHeader = await sessionCookie();
  if (!cookieHeader) {
    return NextResponse.json({ error: 'No autorizado.' }, { status: 401 });
  }
  const { id } = await ctx.params;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 });
  }

  try {
    const res = await fetch(
      `${upstreamBaseUrl()}/api/orders/${encodeURIComponent(id)}/items`,
      {
        method: 'POST',
        headers: {
          Cookie: cookieHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        cache: 'no-store',
      },
    );
    const text = await res.text();
    const payload = text ? JSON.parse(text) : {};
    if (!res.ok) {
      return NextResponse.json(
        {
          error:
            (payload as { message?: string }).message ??
            (payload as { error?: string }).error ??
            'No se pudo agregar el producto.',
        },
        { status: res.status },
      );
    }
    return NextResponse.json(payload, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      {
        error: 'Upstream no disponible.',
        detail: err instanceof Error ? err.message : undefined,
      },
      { status: 502 },
    );
  }
}
