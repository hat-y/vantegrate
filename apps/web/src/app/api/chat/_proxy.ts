import { NextResponse } from 'next/server';
import { authorizeCoreRequest } from '@/app/api/core/_shared';
import { proxyToBackend } from '@/core/lib/backend/proxy';

/**
 * Shared pass-through of the compact chat console BFF routes (T68, ADR-0001
 * D54/D60). The Rust chat API lives at the same `/api/chat/*` paths, so the
 * route files only say which backend path they relay. This owns the wire
 * behavior: session check, public Host (tenant by subdomain), cookie, query
 * string, body, problem+json adaptation and the 502/504 mapping come from
 * `proxyToBackend` / `backendFetch` (T48).
 */

const CHAT_MESSAGES = {
  timeout: 'El servicio de chat no respondió a tiempo.',
  unreachable: 'No se pudo contactar al servicio de chat.',
};

export async function chatProxy(
  req: Request,
  path: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  timeoutMs = 60_000,
): Promise<NextResponse> {
  const auth = await authorizeCoreRequest();
  if (!auth.ok) return auth.response;
  return proxyToBackend({
    source: req,
    path,
    method,
    cookieHeader: auth.cookieHeader,
    timeoutMs,
    messages: CHAT_MESSAGES,
  });
}
