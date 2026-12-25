import { NextRequest, NextResponse } from 'next/server';
import { proxyImports } from '../_proxy';

type Ctx = { params: Promise<{ path: string[] }> };

async function relay(req: NextRequest, ctx: Ctx) {
  return proxyImports(req, (await ctx.params).path);
}

export const GET = relay;
export const PATCH = relay;
export const POST = relay;

const notAllowed = () => NextResponse.json({ error: 'Método no permitido.' }, { status: 405 });

export async function DELETE() {
  return notAllowed();
}
export async function PUT() {
  return notAllowed();
}
