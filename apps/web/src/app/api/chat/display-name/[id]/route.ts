/**
 * PATCH /api/chat/display-name/[id]
 *
 * Actualiza el displayName de una conversación (nombre en Chat Console).
 * Proxy server-to-server hacia bravik-back.
 *
 * Body: { displayName: string }
 *
 * Status codes:
 *   200 — conversación actualizada.
 *   400 — body inválido.
 *   401 — sesión inválida.
 *   404 — conversación no existe.
 *   502 — chat-backend no disponible.
 */

import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';
import { chatClient } from '@/custom/lib/chatClient';

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const cookieStore = await cookies();
    const sessionToken = cookieStore.get('vantegrate_session')?.value;
    if (!sessionToken) {
      return NextResponse.json({ error: 'No autorizado.' }, { status: 401 });
    }
    const decoded = verifyToken(sessionToken);
    if (!decoded) {
      return NextResponse.json({ error: 'Token inválido.' }, { status: 401 });
    }

    const { id: conversationId } = await params;
    if (!conversationId) {
      return NextResponse.json({ error: 'conversation id requerido' }, { status: 400 });
    }

    const body = await req.json();
    const displayName =
      typeof body?.displayName === 'string' ? body.displayName.trim() : '';
    if (!displayName) {
      return NextResponse.json(
        { error: 'displayName requerido (string no vacío)' },
        { status: 400 },
      );
    }

    const result = await chatClient.setDisplayName(conversationId, displayName);
    return NextResponse.json(result, { status: 200 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const statusMatch = message.match(/chat backend devolvió (\d{3})/);
    const status = statusMatch ? Number(statusMatch[1]) : 502;
    return NextResponse.json(
      { error: status === 502 ? 'Chat backend no disponible.' : message },
      { status: status >= 400 && status < 600 ? status : 500 },
    );
  }
}
