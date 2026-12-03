/**
 * POST /api/chat/messages/[id]
 *
 * El cliente (Agent Console) llama a esta ruta para enviar un mensaje
 * outbound en una conversación que está en HITL. Esta ruta actúa como
 * un proxy server-to-server hacia el chat-backend, agregando el
 * INTERNAL_SERVICE_TOKEN y los headers X-User-* desde la sesión actual.
 *
 * Body: { text: string, sentDate?: string }
 *
 * Status codes:
 *   201 — mensaje creado (devuelve el Message).
 *   400 — text vacío.
 *   401 — sesión inválida.
 *   404 — conversación no existe.
 *   409 — ventana de 24h expirada.
 *   429 — cooldown violado.
 *   502 — chat-backend no disponible.
 */

import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';
import { chatClient } from '@/custom/lib/chatClient';

export async function POST(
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
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text) {
      return NextResponse.json({ error: 'text requerido (string no vacío)' }, { status: 400 });
    }

    const sentDate = typeof body?.sentDate === 'string' ? body.sentDate : undefined;

    const message = await chatClient.sendMessage({ conversationId, text, sentDate });
    return NextResponse.json(message, { status: 201 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    // Mapeo de status codes que el back-end reporta
    const statusMatch = message.match(/chat backend devolvió (\d{3})/);
    const status = statusMatch ? Number(statusMatch[1]) : 502;
    return NextResponse.json(
      { error: status === 502 ? 'Chat backend no disponible.' : message },
      { status: status >= 400 && status < 600 ? status : 500 }
    );
  }
}