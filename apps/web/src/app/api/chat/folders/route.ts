/**
 * GET /api/chat/folders — active folders + counts for inbox.
 */

import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';
import { chatClient } from '@/custom/lib/chatClient';

export async function GET() {
  try {
    const cookieStore = await cookies();
    const sessionToken = cookieStore.get('vantegrate_session')?.value;
    if (!sessionToken) {
      return NextResponse.json({ error: 'No autorizado.' }, { status: 401 });
    }
    if (!verifyToken(sessionToken)) {
      return NextResponse.json({ error: 'Token inválido.' }, { status: 401 });
    }

    const result = await chatClient.listFolders();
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
