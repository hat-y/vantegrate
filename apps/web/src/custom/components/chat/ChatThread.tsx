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

import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { listMessages } from '@/custom/lib/chat/chatApi';
import type { Message } from '@/custom/lib/chatClient';
import {
  formatThreadDayLabel,
  localDayKey,
} from '@/custom/lib/chatInterventionWindow';
import ChatMessageItem from './ChatMessageItem';

interface ChatThreadProps {
  conversationId: string;
  initialMessages: Message[];
  onLatestActivity?: (sentDate: string) => void;
}

const POLL_MS = 5000;

export default function ChatThread({
  conversationId,
  initialMessages,
  onLatestActivity,
}: ChatThreadProps) {
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const scrollRef = useRef<HTMLDivElement | null>(null);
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

  // Auto-scroll al último mensaje.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  return (
    <div
      ref={scrollRef}
      className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto bg-background px-4 py-3"
    >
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
                <div className="my-1 flex justify-center" role="separator">
                  <span
                    className="inline-flex items-center rounded-full border border-border-subtle bg-surface px-2.5 py-0.5 text-xs font-medium leading-4 text-text-muted"
                    suppressHydrationWarning
                  >
                    {formatThreadDayLabel(m.sentDate)}
                  </span>
                </div>
              )}
              <ChatMessageItem message={m} />
            </React.Fragment>
          );
        })
      )}
    </div>
  );
}
