'use client';

/**
 * Chat dock against the tenant's AI agent. It uses the public web chat
 * (`POST /api/chat/send`, `GET /api/chat/messages`): the message is queued and
 * the reply arrives on the next poll, the same path as the web widget.
 */

import { useEffect, useRef, useState } from 'react';
import { MessageCircle, X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import type { WebChatMessageDto, WebChatMessagesDto, WebChatSendDto } from '@vantegrate/api-types';
import { FOCUS } from './ui';

const SESSION_KEY = 'arconte-agent-session';
const POLL_MS = 2500;

function sessionId(): string {
  const existing = sessionStorage.getItem(SESSION_KEY);
  if (existing) return existing;
  const created = crypto.randomUUID();
  sessionStorage.setItem(SESSION_KEY, created);
  return created;
}

export default function DemoChatDock() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [human, setHuman] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<WebChatMessageDto[]>([]);
  const session = useRef('');
  const refresh = useRef<() => void>(() => {});
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const id = sessionId();
    session.current = id;
    let cursor: string | undefined;
    let stopped = false;

    async function pull() {
      const query = new URLSearchParams({ sessionId: id });
      if (cursor) query.set('since', cursor);
      const res = await fetch(`/api/chat/messages?${query}`, { cache: 'no-store' });
      if (!res.ok || stopped) return;
      const page = (await res.json()) as WebChatMessagesDto;
      if (page.latestCursor) cursor = page.latestCursor;
      if (page.messages.length === 0) return;
      setMessages((prev) => {
        const incoming = page.messages;
        const kept = prev.filter((message) => {
          if (!message.id.startsWith('local-')) return true;
          return !incoming.some(
            (next) => next.author === 'client' && next.content === message.content,
          );
        });
        const seen = new Set(kept.map((message) => message.id));
        return [...kept, ...incoming.filter((message) => !seen.has(message.id))];
      });
    }

    refresh.current = () => {
      void pull();
    };
    void pull();
    const timer = setInterval(() => void pull(), POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [open]);

  useEffect(() => {
    scroller.current?.scrollTo?.({ top: scroller.current.scrollHeight });
  }, [messages, sending]);

  if (pathname?.includes('/consola') || pathname?.includes('/chat-console')) return null;

  const waiting =
    !human && messages.length > 0 && messages[messages.length - 1]?.author === 'client';

  async function send() {
    const text = draft.trim();
    const id = session.current || sessionId();
    session.current = id;
    if (!text || sending) return;
    setSending(true);
    setError(null);
    setDraft('');
    setMessages((prev) => [
      ...prev,
      {
        id: `local-${crypto.randomUUID()}`,
        sessionId: id,
        channel: 'Web',
        direction: 'inbound',
        author: 'client',
        content: text,
        createdAt: new Date().toISOString(),
      },
    ]);
    try {
      const res = await fetch('/api/chat/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          sessionId: id,
          channel: 'Web',
          chatInput: text,
          displayName: 'Consulta',
        }),
      });
      if (!res.ok) {
        setError('No pude enviar el mensaje.');
        return;
      }
      const body = (await res.json()) as WebChatSendDto;
      setHuman(body.humanInTheLoop);
      refresh.current();
    } catch {
      setError('No pude enviar el mensaje.');
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="fixed bottom-5 right-5 z-50 flex flex-col items-end gap-3">
      {open ? (
        <section
          aria-label="Chat"
          className="flex h-[28rem] w-[22rem] max-w-[calc(100vw-2.5rem)] flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-card"
        >
          <header className="flex items-center justify-between gap-3 border-b border-border-subtle px-4 py-3">
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-semibold">Arconte</p>
              <p className="truncate text-xs text-text-muted">Agente</p>
            </div>
            <button
              type="button"
              aria-label="Cerrar chat"
              onClick={() => setOpen(false)}
              className={`grid size-8 place-items-center rounded-full text-text-muted hover:bg-surface-alt ${FOCUS}`}
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </header>

          <div ref={scroller} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3">
            {messages.length === 0 ? (
              <p className="text-sm leading-5 text-text-muted">Preguntale al agente.</p>
            ) : null}
            {messages.map((message) => {
              const mine = message.author === 'client';
              return (
                <p
                  key={message.id}
                  className={[
                    'max-w-[16rem] rounded-2xl px-3 py-2 text-sm leading-5',
                    mine ? 'self-end bg-primary text-white' : 'self-start bg-surface-alt text-text-main',
                  ].join(' ')}
                >
                  {message.content}
                </p>
              );
            })}
            {waiting ? <p className="text-xs text-text-muted">El agente está escribiendo…</p> : null}
            {human ? (
              <p className="text-xs text-text-muted">La conversación la tiene una persona.</p>
            ) : null}
            {error ? <p className="text-xs text-status-danger">{error}</p> : null}
          </div>

          <form
            className="flex gap-2 border-t border-border-subtle p-3"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              aria-label="Escribir mensaje"
              placeholder="Escribir un mensaje"
              className={`h-9 min-w-0 flex-1 rounded-full border border-border-subtle bg-surface px-3 text-sm ${FOCUS}`}
            />
            <button
              type="submit"
              disabled={sending}
              className={`h-9 rounded-full bg-primary px-3 text-xs font-semibold text-white disabled:opacity-60 ${FOCUS}`}
            >
              Enviar
            </button>
          </form>
        </section>
      ) : null}

      <button
        type="button"
        aria-label={open ? 'Cerrar chat' : 'Abrir chat'}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={`grid size-14 place-items-center rounded-full bg-primary text-white shadow-card ${FOCUS}`}
      >
        {open ? <X className="size-6" aria-hidden="true" /> : <MessageCircle className="size-6" aria-hidden="true" />}
      </button>
    </div>
  );
}
