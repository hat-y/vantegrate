/** Server side: what the chat page and its `frame-ancestors` are built from. */
import type { WebChatChannelDto } from '@vantegrate/api-types';
import { backendFetch } from '@/core/lib/backend/backendFetch';

/** `null` when the key opens nothing, and also when the API cannot be asked: the chat stays closed. */
export async function loadChatChannel(source: Headers, key: string): Promise<WebChatChannelDto | null> {
  try {
    const res = await backendFetch(source, `/api/chat/channel?channelKey=${encodeURIComponent(key)}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const channel = (await res.json()) as WebChatChannelDto;
    return Array.isArray(channel?.sites) ? channel : null;
  } catch {
    return null;
  }
}
