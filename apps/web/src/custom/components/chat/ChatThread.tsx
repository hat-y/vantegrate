'use client';

/**
 * ChatThread — vista cliente del thread de una conversación.
 *
 * - Render server-side inicial (messages llegan como prop).
 * - Polling cada 4s para mensajes nuevos mientras la pestaña está
 *   visible.
 * - Auto-scroll al último mensaje cuando aparece uno nuevo.
 * - Separadores de día estilo WhatsApp (Hoy / Ayer / fecha larga).
 *
 * Inbound vs outbound:
 *   - inbound (cliente)    → bubble gris claro, alineado a la izquierda.
 *   - agentMessage         → bubble violeta, alineado a la derecha.
 *   - humanMessage (no-agent) → bubble violeta claro, derecha.
 *   - bot default          → bubble gris, izquierda (igual a inbound).
 *
 * No nos importa el nombre del modelo acá — diferenciamos por
 * `isInbound` y por `isHumanMessage` / `isAgentMessage`. Si el back
 * marca un mensaje humano outbound como `isHumanMessage=true`, lo
 * mostramos como mensaje del agente (derecha).
 */

import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { Message } from '@/custom/lib/chatClient';
import {
  formatMessageClock,
  formatThreadDayLabel,
  localDayKey,
} from '@/custom/lib/chatInterventionWindow';
import MarkdownText from './MarkdownText';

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
  const lastIdRef = useRef<string | null>(
    initialMessages.length > 0
      ? initialMessages[initialMessages.length - 1].id
      : null,
  );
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

  // Polling — solo si la pestaña está visible.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function poll() {
      if (cancelled || document.visibilityState !== 'visible') {
        schedule();
        return;
      }
      try {
        const res = await fetch(`/api/chat/messages/${conversationId}/poll`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lastId: lastIdRef.current }),
          cache: 'no-store',
        });
        if (!res.ok) {
          schedule();
          return;
        }
        const data = await res.json();
        if (cancelled) return;
        if (Array.isArray(data.messages) && data.messages.length > 0) {
          setMessages((prev) => {
            const seen = new Set(prev.map((m) => m.id));
            const fresh = data.messages.filter((m: Message) => !seen.has(m.id));
            if (fresh.length === 0) return prev;
            return [...prev, ...fresh];
          });
          if (data.lastId) lastIdRef.current = data.lastId;
        }
      } catch {
        // Silenciar errores de red transitorios; el próximo poll reintenta.
      }
      schedule();
    }

    function schedule() {
      if (cancelled) return;
      timer = setTimeout(poll, POLL_MS);
    }

    timer = setTimeout(poll, POLL_MS);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [conversationId]);

  // Auto-scroll al último mensaje.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  return (
    <div
      ref={scrollRef}
      className="flex-1 overflow-y-auto px-6 py-6 space-y-3 bg-background"
    >
      {messages.length === 0 ? (
        <div className="flex items-center justify-center h-full text-sm text-text-muted">
          Esta conversación todavía no tiene mensajes.
        </div>
      ) : (
        messages.map((m, idx) => {
          const isOutbound = !m.isInbound;
          const isFirstOutbound = isOutbound && idx === 0;
          const dayKey = localDayKey(m.sentDate);
          const prevDayKey =
            idx > 0 ? localDayKey(messages[idx - 1].sentDate) : null;
          const showDaySeparator = Boolean(dayKey && dayKey !== prevDayKey);

          return (
            <React.Fragment key={m.id}>
              {showDaySeparator && (
                <div className="flex justify-center py-2" role="separator">
                  <span
                    className="inline-flex items-center rounded-full bg-surface border border-border-subtle px-3 py-1 text-[11px] font-medium text-text-muted shadow-sm"
                    suppressHydrationWarning
                  >
                    {formatThreadDayLabel(m.sentDate)}
                  </span>
                </div>
              )}
              <div
                className={`flex ${isOutbound ? 'justify-end' : 'justify-start'} gap-3`}
              >
                {!isOutbound && (
                  <div className="w-8 h-8 rounded bg-surface-alt shrink-0 mt-1 flex items-center justify-center text-[10px] font-bold text-text-muted">
                    {(m.displayName && m.displayName.trim()[0]?.toUpperCase()) ||
                      (m.text && m.text.trim()[0]?.toUpperCase()) ||
                      '?'}
                  </div>
                )}
                <div
                  className={`relative max-w-[80%] rounded-2xl px-4 py-3.5 shadow-sm ${
                    isOutbound
                      ? 'bg-primary text-white rounded-br-md'
                      : 'bg-surface text-text-main border border-border-subtle rounded-bl-md'
                  }`}
                >
                  {!isOutbound && m.displayName && (
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-text-muted mb-1">
                      {m.displayName}
                    </div>
                  )}
                  <MarkdownText text={m.text} isOutbound={isOutbound} />
                  <div
                    className={`text-[10px] mt-1.5 ${
                      isOutbound
                        ? 'text-primary-soft/80'
                        : 'text-text-muted text-right'
                    }`}
                    suppressHydrationWarning
                  >
                    {formatMessageClock(m.sentDate)}
                  </div>
                  {isFirstOutbound && (
                    <div
                      className="absolute -right-8 top-1/2 -translate-y-1/2 bg-primary-soft p-1 rounded-full border border-primary/20"
                      aria-label="Mensaje del bot"
                    >
                      <svg
                        className="w-3.5 h-3.5 text-primary"
                        fill="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path d="M13 2L4 14h7v8l9-12h-7V2z" />
                      </svg>
                    </div>
                  )}
                </div>
              </div>
            </React.Fragment>
          );
        })
      )}
    </div>
  );
}
