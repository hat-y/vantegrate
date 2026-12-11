import 'server-only';

/**
 * Server-side read of one conversation for the thread pane
 * (`GET /api/chat/conversations/{id}`, D63) and of its first message page. Session cookie, public Host
 * via `backendFetch`; the id is one encoded path
 * segment. Typed by the typeshare DTO.
 */

import { cookies } from 'next/headers';
import type { ChatConversationDto, ChatMessageDto, ChatMessagePageDto } from '@vantegrate/api-types';
import { demoConversation, demoMessages } from '@/core/modules/arconte/lib/demoConsole';
import { backendFetch } from '@/core/lib/backend/backendFetch';

const TIMEOUT_MS = 10_000;

/** `null` when the conversation does not exist (404); throws on any other failure. */
export async function getConversationServer(id: string): Promise<ChatConversationDto | null> {
  const demo = demoConversation(id);
  if (demo) return demo;
  const token = (await cookies()).get('vantegrate_session')?.value;
  if (!token) throw new Error('chat: no hay sesión de usuario (vantegrate_session)');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await backendFetch(null, `/api/chat/conversations/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: { Cookie: `vantegrate_session=${token}` },
      signal: controller.signal,
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`chat backend devolvió ${res.status}`);
    return (await res.json()) as ChatConversationDto;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Newest page of the thread (`order=desc`, D65), still oldest -> newest within the page;
 * `nextCursor` is set while older messages exist. Throws when the backend does not answer 2xx.
 */
export async function listMessagesServer(
  id: string,
  limit = 100,
): Promise<{ messages: ChatMessageDto[]; nextCursor: string | null }> {
  const demo = demoMessages(id);
  if (demo) return { messages: demo.messages.slice(-limit), nextCursor: null };
  const token = (await cookies()).get('vantegrate_session')?.value;
  if (!token) throw new Error('chat: no hay sesión de usuario (vantegrate_session)');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await backendFetch(
      null,
      `/api/chat/conversations/${encodeURIComponent(id)}/messages?order=desc&limit=${limit}`,
      {
        method: 'GET',
        headers: { Cookie: `vantegrate_session=${token}` },
        signal: controller.signal,
      },
    );
    if (!res.ok) throw new Error(`chat backend devolvió ${res.status}`);
    const page = (await res.json()) as ChatMessagePageDto;
    return { messages: page.messages, nextCursor: page.nextCursor ?? null };
  } finally {
    clearTimeout(timer);
  }
}
