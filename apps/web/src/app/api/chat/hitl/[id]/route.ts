/**
 * PUT /api/chat/hitl/[id]
 *
 * Toggle de HITL (Human-In-The-Loop) para una conversación. Proxy
 * server-to-server hacia el chat-backend.
 *
 * Body: { isHumanInTheLoop: boolean }
 *
 * Status codes:
 *   200 — conversación actualizada.
 *   400 — body inválido.
 *   401 — sesión inválida.
 *   404 — conversación no existe.
 *   409 — ventana de 24h expirada (sólo en take).
 *   502 — chat-backend no disponible.
 */

import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';
import { chatClient } from '@/custom/lib/chatClient';

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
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
    if (typeof body?.isHumanInTheLoop !== 'boolean') {
      return NextResponse.json(
        { error: 'isHumanInTheLoop requerido (boolean)' },
        { status: 400 }
      );
    }

    const conversation = await chatClient.setHumanInTheLoop(
      conversationId,
      body.isHumanInTheLoop
    );
    return NextResponse.json(conversation, { status: 200 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const statusMatch = message.match(/chat backend devolvió (\d{3})/);
    const status = statusMatch ? Number(statusMatch[1]) : 502;
    return NextResponse.json(
      { error: status === 502 ? 'Chat backend no disponible.' : message },
      { status: status >= 400 && status < 600 ? status : 500 }
    );
  }
}