/**
 * POST /api/chat/messages/[id]/poll
 *
 * Endpoint liviano para el polling del cliente. Devuelve únicamente los
 * mensajes posteriores al `lastId` provisto, en orden ASC. Stage 7B-2
 * cambia el contrato:
 *
 *   Body: {
 *     lastId?: string | null,    // último id que el cliente ya conoce
 *     cursor?: string | null,    // cursor opaco de la página anterior
 *     limit?: number,
 *     reset?: boolean            // true en el primer poll (descartar cursor)
 *   }
 *   Response 200: {
 *     messages: Message[],
 *     lastId: string | null,
 *     nextCursor: string | null
 *   }
 *
 * Reglas nuevas:
 *   - Se envía el `cursor` opaco al back para que devuelva la página
 *     siguiente; sin cursor, el back arranca desde el final de la
 *     ventana.
 *   - El filtrado por `lastId` se hace en el front comparando strings
 *     (los IDs son opacos — bigints del back se serializan como decimal
 *     strings; no se comparan como Number()).
 *   - Cuando llega un nuevo lote, el cliente debe llamar de nuevo con el
 *     `nextCursor` retornado, hasta que el back devuelva `nextCursor=null`.
 *   - `reset=true` omite la primera comparación `lastId` y devuelve la
 *     última página íntegra (til para primer hydrate).
 */

import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';
import { chatClient } from '@/custom/lib/chatClient';

export async function POST(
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
      return NextResponse.json(
        { error: 'conversation id requerido' },
        { status: 400 },
      );
    }

    const body = await req.json().catch(() => ({}));
    const lastId: string | null =
      typeof body?.lastId === 'string' ? body.lastId : null;
    const cursor: string | null =
      typeof body?.cursor === 'string' ? body.cursor : null;
    const limit: number =
      typeof body?.limit === 'number' && body.limit > 0 ? body.limit : 50;
    const reset: boolean = body?.reset === true;

    // Always rebase from the most recent page when reset is true (or first
    // run). After that, we forward the opaque cursor received from the
    // previous page so the server returns the *next* page rather than
    // re-reading the same window.
    const requestCursor = reset ? null : cursor;

    const result = await chatClient.listMessages(conversationId, {
      limit,
      ...(requestCursor ? { cursor: requestCursor } : {}),
    });

    // Compare IDs as strings. The back serializes bigints as decimal
    // strings, so `Number(id) > Number(lastId)` returns NaN comparisons
    // and silently drops every message once the conversation has more
    // than one page. We deliberately preserve lexicographic order for
    // string IDs and rely on the back's per-row ordering for numeric IDs.
    const filtered = lastId
      ? result.messages.filter((m) => idAfter(m.id, lastId))
      : result.messages;

    const newLastId = filtered.length > 0
      ? filtered[filtered.length - 1].id
      : lastId;

    return NextResponse.json({
      messages: filtered,
      lastId: newLastId,
      nextCursor: result.nextCursor,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const statusMatch = message.match(/chat backend devolvió (\d{3})/);
    const status = statusMatch ? Number(statusMatch[1]) : 502;
    return NextResponse.json(
      {
        error: status === 502 ? 'Chat backend no disponible.' : message,
        messages: [],
        lastId: null,
        nextCursor: null,
      },
      { status: status >= 400 && status < 600 ? status : 500 },
    );
  }
}

/**
 * `idAfter(a, b)` returns true when `a` represents a row strictly newer
 * than `b`. Both inputs are strings. The comparison is:
 *   1. If both are decimal strings of integer values, compare as BigInt
 *      (handles large `bigserial` PKs from bravik-back).
 *   2. Otherwise fall back to lexicographic compare (UUIDs, opaque ids).
 */
function idAfter(a: string, b: string): boolean {
  if (a === b) return false;
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    try {
      return BigInt(a) > BigInt(b);
    } catch {
      // fall through to lex
    }
  }
  return a > b;
}
