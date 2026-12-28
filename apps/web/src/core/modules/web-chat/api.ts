/** The public chat API, as the frame calls it: with the channel key and never with cookies. */
import type { WebChatMessageDto, WebChatMessagesDto, WebChatSendDto } from '@vantegrate/api-types';

export type Failure = 'closed' | 'blocked' | 'session' | 'busy' | 'name' | 'refused' | 'network';

const TIMEOUT_MS = 20_000;

interface Refusal {
  failure: Failure;
  /** Seconds, when the API said. */
  retryAfter?: number;
}

async function failureOf(res: Response): Promise<Failure> {
  const problem = (await res.json().catch(() => null)) as
    | { code?: string; errors?: { pointer?: string }[] }
    | null;
  if (problem?.code === 'CHAT_NOT_AVAILABLE') return 'closed';
  if (problem?.code === 'CONTACT_BLOCKED') return 'blocked';
  if (problem?.code === 'CHAT_SESSION_UNAVAILABLE') return 'session';
  if (res.status === 429) return 'busy';
  if (problem?.errors?.some((e) => e.pointer === '/displayName')) return 'name';
  return res.status === 400 ? 'refused' : 'network';
}

async function request<T>(url: string, init: RequestInit): Promise<{ data: T } | Refusal> {
  try {
    const res = await fetch(url, {
      ...init,
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      const retryAfter = Number(res.headers.get('retry-after')) || undefined;
      return { failure: await failureOf(res), retryAfter };
    }
    return { data: (await res.json()) as T };
  } catch {
    return { failure: 'network' };
  }
}

export function readMessages(channelKey: string, sessionId: string, since: string | null) {
  const query = new URLSearchParams({ sessionId, channelKey });
  if (since) query.set('since', since);
  return request<WebChatMessagesDto>(`/api/chat/messages?${query}`, {});
}

export function sendMessage(
  channelKey: string,
  sessionId: string,
  name: string,
  text: string,
  idempotencyKey: string,
) {
  return request<WebChatSendDto>('/api/chat/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ channelKey, channel: 'Web', sessionId, displayName: name, chatInput: text }),
  });
}

export type ChatMessage = Pick<WebChatMessageDto, 'id' | 'author' | 'content' | 'createdAt'>;
