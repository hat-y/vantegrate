/**
 * PATCH /api/chat/folder/[id]
 * Body: { folderId: string | null }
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
    if (!verifyToken(sessionToken)) {
      return NextResponse.json({ error: 'Token inválido.' }, { status: 401 });
    }

    const { id: conversationId } = await params;
    if (!conversationId) {
      return NextResponse.json({ error: 'conversation id requerido' }, { status: 400 });
    }

    const body = await req.json();
    const folderId =
      body?.folderId === null
        ? null
        : typeof body?.folderId === 'string'
          ? body.folderId
          : undefined;
    if (folderId === undefined) {
      return NextResponse.json(
        { error: 'folderId requerido (string o null)' },
        { status: 400 },
      );
    }

    const result = await chatClient.moveConversationFolder(conversationId, folderId);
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
