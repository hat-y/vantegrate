/**
 * chatClient — RSC fetch helper para hablar con bravik-back.
 *
 * Server-to-server: corre en el server (RSC). El navegador nunca habla
 * con el back directamente; usa las fachadas BFF en `src/app/api/chat/*`.
 *
 * Auth: el back (Fastify / @fastify/jwt) espera un JWT firmado con
 * `JWT_SECRET` en `Authorization: Bearer <jwt>`. La cookie
 * `vantegrate_session` la setea server-side el BFF de login (Stage 7B-1);
 * el token debe matchear el mismo `JWT_SECRET` que firma bravik-back.
 *
 * Stage 7B-2 transport: todas las rutas bravik-back viven bajo `/api/*`,
 * por lo que este cliente agrega el prefijo `api` para cada endpoint.
 * Los consumer-facing types se mantienen estables (id de conversación /
 * id de mensaje serializados como strings, incluyendo bigints).
 *
 * Expone:
 *   - listConversations() — inbox.
 *   - listMessages()      — drawer de thread.
 *   - sendMessage()       — agent outbound en HITL.
 *   - setHumanInTheLoop() — toggle de HITL.
 *   - setDisplayName()    — nombre del contacto en consola.
 */

import 'server-only';
import { cookies } from 'next/headers';

const TIMEOUT_MS = 10_000;

function getBackendUrl(): string {
      // Prefer BACK_URL; aliases kept for legacy .env files.
  const raw = process.env.BACK_URL ?? process.env.BRAVIK_BACK_URL ?? process.env.CHAT_BACKEND_URL;
  const fallback = raw ?? 'http://localhost:3000';
  return fallback.replace(/\/$/, '');
}

async function getUserCookieHeader(): Promise<string> {
  // RSC: async cookies() desde Next 15+. La sesión la setea
  // server-side el BFF de login, así que acá ya está en la cookie.
  // Stage 7B-2: devolvemos el `Cookie:` header crudo en vez de extraer
  // solo el token — el back acepta el header tal cual llega del browser,
  // sin re-encodear el JWT.
  const cookieStore = await cookies();
  const token = cookieStore.get('vantegrate_session')?.value;
  if (!token) {
    throw new Error('chatClient: no hay session de usuario (vantegrate_session)');
  }
  return `vantegrate_session=${token}`;
}

// ============================================================================
// Tipos (acá en el front hasta que publiquemos @vantegrate/chat-types)
// ============================================================================

export interface Conversation {
  id: string;
  manyChatId: string;
  phoneNumber: string | null;
  subscriberId: string | null;
  displayName: string | null;
  channel: string;
  isHumanInTheLoop: boolean;
  needsHumanIntervention: boolean;
  hadHumanIntervention: boolean;
  isClosed: boolean;
  closedAt: string | null;
  lastMessageDate: string;
  lastMessagePreview: string | null;
  folderId: string | null;
  /** Latest Rating event 1–5, or null if never rated. */
  rating?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChatFolder {
  id: string;
  key: string;
  label: string;
  sortOrder: number;
  archivedAt: string | null;
  conversationCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChatFolderRule {
  id: string;
  folderId: string;
  name: string;
  matchChannel: 'Whatsapp' | 'Instagram' | 'TikTok' | 'Web' | null;
  matchNeedsHuman: boolean | null;
  matchIsHitl: boolean | null;
  matchIsClosed: boolean | null;
  enabled: boolean;
  priority: number;
  createdAt: string;
  updatedAt: string;
}

export interface Message {
  id: string;
  conversationId: string;
  text: string;
  isInbound: boolean;
  isAgentMessage: boolean;
  isHumanMessage: boolean;
  displayName: string | null;
  sentDate: string;
  createdAt: string;
}

export interface ListConversationsParams {
  cursor?: string | null;
  limit?: number;
  onlyNeedsHuman?: boolean;
  /** Numeric folder id, or `none` for unfiled. */
  folderId?: string | 'none';
}

export interface ListConversationsResult {
  conversations: Conversation[];
  nextCursor: string | null;
}

export interface ListMessagesParams {
  cursor?: string | null;
  limit?: number;
}

export interface ListMessagesResult {
  messages: Message[];
  nextCursor: string | null;
}

export interface SendMessageParams {
  conversationId: string;
  text: string;
  sentDate?: string;
}

// ============================================================================
// Implementación
// ============================================================================

/**
 * Construye la URL con el prefijo `/api` consistente con bravik-back.
 * Acepta paths absolutos del caller (`/chat/...`) y agrega el prefijo si
 * ya vienen normalizados — esto evita footguns futuros cuando alguien
 * pegue un path nuevo sin prefijo en alguna fachada.
 */
function withApiPrefix(path: string): string {
  if (path.startsWith('/api/')) return path;
  if (path.startsWith('/')) return `/api${path}`;
  return `/api/${path}`;
}

async function request<T>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  query?: Record<string, string | number | boolean>
): Promise<T> {
  const baseUrl = getBackendUrl();
  const cookieHeader = await getUserCookieHeader();

  const searchParams = new URLSearchParams();
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) {
        searchParams.set(k, String(v));
      }
    }
  }
  const qs = searchParams.toString();
  const url = `${baseUrl}${withApiPrefix(path)}${qs ? `?${qs}` : ''}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const headers: Record<string, string> = {
      Cookie: cookieHeader,
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
      cache: 'no-store',
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`chat backend devolvió ${res.status}: ${text}`);
    }
    if (res.status === 204) {
      return undefined as T;
    }
    const text = await res.text();
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  } finally {
    clearTimeout(timer);
  }
}

export const chatClient = {
  listConversations: (params: ListConversationsParams = {}): Promise<ListConversationsResult> => {
    const query: Record<string, string | number | boolean> = {};
    if (params.cursor) query.cursor = params.cursor;
    if (params.limit !== undefined) query.limit = params.limit;
    if (params.onlyNeedsHuman) query.onlyNeedsHuman = 'true';
    if (params.folderId) query.folderId = params.folderId;
    return request<ListConversationsResult>(
      'GET',
      '/chat/conversations',
      undefined,
      query,
    );
  },

  listFolders: (): Promise<{ folders: ChatFolder[]; unfiledCount?: number }> => {
    return request<{ folders: ChatFolder[]; unfiledCount?: number }>(
      'GET',
      '/chat/folders',
    );
  },

  listFoldersAdmin: (): Promise<{ folders: ChatFolder[]; unfiledCount?: number }> => {
    return request<{ folders: ChatFolder[]; unfiledCount?: number }>(
      'GET',
      '/chat/folders/admin',
    );
  },

  createFolder: (body: {
    key: string;
    label: string;
    sortOrder?: number;
  }): Promise<ChatFolder> => {
    return request<ChatFolder>('POST', '/chat/folders/admin', body);
  },

  updateFolder: (
    id: string,
    body: { label?: string; sortOrder?: number; archived?: boolean },
  ): Promise<ChatFolder> => {
    return request<ChatFolder>('PATCH', `/chat/folders/${id}`, body);
  },

  moveConversationFolder: (
    conversationId: string,
    folderId: string | null,
  ): Promise<{ id: string; folderId: string | null }> => {
    return request<{ id: string; folderId: string | null }>(
      'PATCH',
      `/chat/conversations/${conversationId}/folder`,
      { folderId },
    );
  },

  listFolderRules: (): Promise<ChatFolderRule[]> => {
    return request<ChatFolderRule[]>('GET', '/chat/folder-rules');
  },

  createFolderRule: (body: {
    folderId: string;
    name: string;
    matchChannel?: 'Whatsapp' | 'Instagram' | 'TikTok' | 'Web' | null;
    matchNeedsHuman?: boolean | null;
    matchIsHitl?: boolean | null;
    matchIsClosed?: boolean | null;
    enabled?: boolean;
    priority?: number;
  }): Promise<ChatFolderRule> => {
    return request<ChatFolderRule>('POST', '/chat/folder-rules', body);
  },

  updateFolderRule: (
    id: string,
    body: Partial<{
      folderId: string;
      name: string;
      matchChannel: 'Whatsapp' | 'Instagram' | 'TikTok' | 'Web' | null;
      matchNeedsHuman: boolean | null;
      matchIsHitl: boolean | null;
      matchIsClosed: boolean | null;
      enabled: boolean;
      priority: number;
    }>,
  ): Promise<ChatFolderRule> => {
    return request<ChatFolderRule>('PATCH', `/chat/folder-rules/${id}`, body);
  },

  deleteFolderRule: (id: string): Promise<void> => {
    return request<void>('DELETE', `/chat/folder-rules/${id}`);
  },

  listMessages: (
    conversationId: string,
    params: ListMessagesParams = {},
  ): Promise<ListMessagesResult> => {
    const query: Record<string, string | number | boolean> = {};
    if (params.cursor) query.cursor = params.cursor;
    if (params.limit !== undefined) query.limit = params.limit;
    return request<ListMessagesResult>(
      'GET',
      `/chat/conversations/${conversationId}/messages`,
      undefined,
      query,
    );
  },

  sendMessage: (params: SendMessageParams): Promise<Message> => {
    const body: Record<string, unknown> = { text: params.text };
    if (params.sentDate) body.sentDate = params.sentDate;
    return request<Message>(
      'POST',
      `/chat/conversations/${params.conversationId}/messages`,
      body,
    );
  },

  setHumanInTheLoop: (
    conversationId: string,
    isHumanInTheLoop: boolean,
  ): Promise<Conversation> => {
    return request<Conversation>(
      'PUT',
      `/chat/conversations/${conversationId}/human-in-the-loop`,
      { isHumanInTheLoop },
    );
  },

  setDisplayName: (
    conversationId: string,
    displayName: string,
  ): Promise<{ id: string; displayName: string }> => {
    return request<{ id: string; displayName: string }>(
      'PATCH',
      `/chat/conversations/${conversationId}/display-name`,
      { displayName },
    );
  },

  setRating: (
    conversationId: string,
    rating: number,
    comment?: string,
  ): Promise<{
    id: string;
    conversationId: string;
    rating: number;
    comment: string | null;
  }> => {
    const body: Record<string, unknown> = { rating };
    if (comment !== undefined) body.comment = comment;
    return request(
      'POST',
      `/chat/conversations/${conversationId}/rating`,
      body,
    );
  },
};

// Export para tests / para consumidores que prefieran prefijo explícito.
export { withApiPrefix };
