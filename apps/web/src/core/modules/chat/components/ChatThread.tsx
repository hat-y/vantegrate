'use client';

/**
 * ChatThread — vista cliente del thread de una conversación.
 *
 * - Render server-side inicial (messages llegan como prop).
 * - Polling cada 5s para mensajes nuevos mientras la pestaña está
 *   visible.
 * - Auto-scroll al último mensaje cuando aparece uno nuevo.
 * - Separadores de día estilo WhatsApp (Hoy / Ayer / fecha larga).
 *
 * Each message renders through ChatMessageItem (client / bot / human /
 * system, artboard 04).
 */

import React, { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { listMessages } from '@/core/modules/chat/lib/chatApi';
import type { Message } from '@/core/modules/chat/lib/chatClient';
import {
  formatThreadDayLabel,
  localDayKey,
} from '@/core/modules/chat/lib/chatInterventionWindow';
import ConversationDocumentCard from '@/core/modules/arconte/components/ConversationDocumentCard';
import { threadCards } from '@/core/modules/arconte/lib/console';
import { ArconteRequestError } from '@/core/modules/arconte/lib/client';
import { useConversationDocuments } from '@/core/modules/arconte/lib/useConversationDocuments';
import ConversationDocumentChips from '@/core/modules/arconte/components/ConversationDocumentChips';
import { isEmailChannel } from '@/core/modules/chat/lib/emailMessage';
import { useChatConsoleMode } from './ChatConsoleMode';
import ChatMessageItem from './ChatMessageItem';
import { useChatConsoleChrome } from './ChatConsoleChrome';
import { messageRole } from './chatConsoleModel';

interface ChatThreadProps {
  conversationId: string;
  initialMessages: Message[];
  /** Position of the oldest loaded message while older ones exist (D65). */
  initialNextCursor?: string | null;
  /** Channel of the conversation: an Email one renders its messages as plain mail text. */
  channel?: string | null;
  onLatestActivity?: (sentDate: string) => void;
}

const POLL_MS = 5000;
/** A longer silence starts a new run, so its hour is said again. */
const RUN_GAP_MS = 5 * 60_000;

function sameRun(before: Message | undefined, m: Message): boolean {
  if (!before || messageRole(m) === 'system') return false;
  return (
    messageRole(before) === messageRole(m) &&
    before.displayName === m.displayName &&
    localDayKey(before.sentDate) === localDayKey(m.sentDate) &&
    Date.parse(m.sentDate) - Date.parse(before.sentDate) <= RUN_GAP_MS
  );
}

export default function ChatThread({
  conversationId,
  initialMessages,
  initialNextCursor = null,
  channel,
  onLatestActivity,
}: ChatThreadProps) {
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  // Arconte mode: the card of each document goes right after the message that carried it.
  const { mode } = useChatConsoleMode();
  // An email's documents are its attachments: chips in either console mode, never cards.
  const email = isEmailChannel(channel);
  const documents = useConversationDocuments(conversationId, mode === 'arconte' || email);
  const documentList = documents.data?.documents;
  const cards = useMemo(
    () => threadCards(messages.map((m) => m.id), email ? [] : (documentList ?? [])),
    [messages, documentList, email],
  );
  const phone = useChatConsoleChrome().breakpoint === 'phone';
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [olderCursor, setOlderCursor] = useState<string | null>(initialNextCursor);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState(false);
  // Scroll height before a prepend (restored after it) / flag that skips the jump to the bottom.
  const prependFromRef = useRef<number | null>(null);
  // Effect Event keeps the latest `onLatestActivity` without mirroring it into a
  // ref during render: the polling effect reads it, the identity change never
  // re-arms the effect.
  const notifyLatestActivity = useEffectEvent((sentDate: string) => {
    onLatestActivity?.(sentDate);
  });

  useEffect(() => {
    const last = messages[messages.length - 1];
    if (last?.sentDate) {
      notifyLatestActivity(last.sentDate);
    }
  }, [messages]);

  // Polling (react-query) — solo si la pestaña está visible. Pide los mensajes
  // posteriores al último conocido (`GET .../messages?since=`, T61).
  const lastSentRef = useRef<string | null>(initialMessages.at(-1)?.sentDate ?? null);
  const poll = useQuery({
    queryKey: ['chat-console', 'thread-poll', conversationId],
    queryFn: () => listMessages(conversationId, { since: lastSentRef.current ?? undefined, limit: 200 }),
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
    gcTime: 0,
  });
  const polled = poll.data;
  useEffect(() => {
    if (!polled?.messages?.length) return;
    setMessages((prev) => {
      const seen = new Set(prev.map((m) => m.id));
      const fresh = polled.messages.filter((m) => !seen.has(m.id));
      if (fresh.length === 0) return prev;
      const next = [...prev, ...fresh];
      lastSentRef.current = next[next.length - 1].sentDate;
      return next;
    });
  }, [polled]);

  async function loadOlder() {
    if (!olderCursor || loadingOlder) return;
    setLoadingOlder(true);
    setOlderError(false);
    try {
      const page = await listMessages(conversationId, { order: 'desc', cursor: olderCursor, limit: 100 });
      prependFromRef.current = scrollRef.current?.scrollHeight ?? 0;
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        return [...page.messages.filter((m) => !seen.has(m.id)), ...prev];
      });
      setOlderCursor(page.nextCursor ?? null);
    } catch {
      setOlderError(true);
    } finally {
      setLoadingOlder(false);
    }
  }

  // A shorter thread (the keyboard, a taller box) keeps showing the last message to who was there.
  const atEndRef = useRef(true);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (atEndRef.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Auto-scroll al último mensaje; al anteponer mensajes viejos se mantiene la posición.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (prependFromRef.current !== null) {
      el.scrollTop += el.scrollHeight - prependFromRef.current;
      prependFromRef.current = null;
      return;
    }
    el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  return (
    <div
      ref={scrollRef}
      data-testid="chat-thread-scroll"
      onScroll={(e) => {
        const el = e.currentTarget;
        atEndRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      }}
      // A phone spaces each message by what it follows (ChatMessageItem).
      className={`flex min-h-0 flex-1 flex-col overflow-y-auto bg-background px-4 ${phone ? 'pt-3 pb-4' : 'gap-1.5 py-3'}`}
    >
      {olderCursor ? (
        <div className="flex flex-col items-center gap-1">
          <button
            type="button"
            onClick={() => void loadOlder()}
            disabled={loadingOlder}
            className="inline-flex h-8 items-center rounded-lg border border-border-subtle bg-surface px-3 text-xs font-semibold text-text-main hover:bg-surface-alt disabled:cursor-not-allowed disabled:text-text-muted"
          >
            {loadingOlder ? 'Cargando…' : 'Cargar mensajes anteriores'}
          </button>
          {olderError ? (
            <p role="alert" className="text-xs text-status-warning">
              No se pudieron cargar los mensajes anteriores. Reintentá.
            </p>
          ) : null}
        </div>
      ) : null}
      {messages.length === 0 ? (
        <div className="flex items-center justify-center h-full text-sm text-text-muted">
          Esta conversación todavía no tiene mensajes.
        </div>
      ) : (
        messages.map((m, idx) => {
          const dayKey = localDayKey(m.sentDate);
          const prevDayKey =
            idx > 0 ? localDayKey(messages[idx - 1].sentDate) : null;
          const showDaySeparator = Boolean(dayKey && dayKey !== prevDayKey);

          return (
            <React.Fragment key={m.id}>
              {showDaySeparator && (
                <div className={`flex justify-center ${phone ? 'mt-4 mb-1' : 'my-1'}`} role="separator">
                  <span
                    className="inline-flex items-center rounded-full border border-border-subtle bg-surface px-2.5 py-0.5 text-xs font-medium leading-4 text-text-muted"
                    suppressHydrationWarning
                  >
                    {formatThreadDayLabel(m.sentDate)}
                  </span>
                </div>
              )}
              <ChatMessageItem
                message={m}
                channel={channel}
                phone={phone}
                // A document card between two messages breaks their run.
                continues={phone && sameRun(messages[idx - 1], m) && !cards.byMessage.has(messages[idx - 1].id)}
              />
              {cards.byMessage.get(m.id)?.map((doc) => (
                <ConversationDocumentCard key={`doc-${doc.id}`} doc={doc} />
              ))}
            </React.Fragment>
          );
        })
      )}
      {cards.loose.map((doc) => (
        <ConversationDocumentCard key={`doc-${doc.id}`} doc={doc} />
      ))}
      {email && documentList ? <ConversationDocumentChips documents={documentList} /> : null}
      {/* An email's chips stay absent for someone who may not read them; any other failure is said. */}
      {documents.isError &&
      (!email || (documents.error instanceof ArconteRequestError && documents.error.status !== 403)) ? (
        <p role="alert" className="text-xs text-status-danger">
          No se pudieron cargar los documentos de Arconte de esta conversación.{' '}
          <button type="button" className="font-semibold underline" onClick={() => void documents.refetch()}>
            Reintentar
          </button>
        </p>
      ) : null}
    </div>
  );
}
