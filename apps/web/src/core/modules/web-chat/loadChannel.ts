/** Server side: what the chat page and its `frame-ancestors` are built from. */
import type { WebChatChannelDto } from '@vantegrate/api-types';
import { backendFetch } from '@/core/lib/backend/backendFetch';
import { resolvePublicHost } from '@/core/lib/backend/publicHost';

/** How long an answer is reused: a removed site can still frame the chat for this long… */
const FRESH_MS = 10_000;
/** …and for this long while the API cannot be read. */
const STALE_MS = 60_000;
const MAX_ENTRIES = 500;
const RETRY_AFTER_MS = [250, 750];

/** By public host (the company) and channel key. Only open answers of the API, never failures. */
const cache = new Map<string, { at: number; channel: WebChatChannelDto }>();

/** `null`: the key opens nothing. `undefined`: the API could not be read (429, down, no answer). */
async function ask(source: Headers, key: string): Promise<WebChatChannelDto | null | undefined> {
  try {
    const res = await backendFetch(source, `/api/chat/channel?channelKey=${encodeURIComponent(key)}`, {
      signal: AbortSignal.timeout(3000),
    });
    if (res.status === 429 || res.status >= 500) return undefined;
    if (!res.ok) return null;
    const channel = (await res.json()) as WebChatChannelDto;
    return Array.isArray(channel?.sites) ? channel : null;
  } catch {
    return undefined;
  }
}

/** `null` when the key opens nothing, and also when the API cannot be asked: the chat stays closed. */
export async function loadChatChannel(source: Headers, key: string): Promise<WebChatChannelDto | null> {
  const host = resolvePublicHost(source);
  const id = host ? `${host}\n${key}` : null;
  const kept = id ? cache.get(id) : undefined;
  const age = kept ? Date.now() - kept.at : Infinity;
  if (kept && age < FRESH_MS) return kept.channel;

  let channel = await ask(source, key);
  if (channel === undefined && kept && age < STALE_MS) return kept.channel;
  for (const wait of RETRY_AFTER_MS) {
    if (channel !== undefined) break;
    await new Promise((resolve) => setTimeout(resolve, wait));
    channel = await ask(source, key);
  }
  if (channel === undefined) console.warn('[web-chat] channel not read: its chat stays hidden');
  if (id && channel !== undefined) {
    cache.delete(id);
    if (channel) {
      if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
      cache.set(id, { at: Date.now(), channel });
    }
  }
  return channel ?? null;
}
