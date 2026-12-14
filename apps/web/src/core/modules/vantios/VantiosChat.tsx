'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import { isVantiosShortcut, parseSse } from './sse';
import './vantios.css';

interface ViewChip {
  app: string;
  tab: string;
  appLabel: string;
  tabLabel: string;
  componentKey: string | null;
}

interface Step {
  label: string;
  done: boolean;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  steps: Step[];
}

const ASSISTANT = 'VantiOS';

function initialsOf(name: string): string {
  const c = name.trim().charAt(0);
  return c ? c.toUpperCase() : 'U';
}

function routeOf(pathname: string | null): { app: string; tab: string } | null {
  const parts = (pathname ?? '').split('/').filter(Boolean);
  const app = parts[0];
  const tab = parts[1];
  if (!app || !tab || app === 'setup' || app === 'inicio') return null;
  return { app, tab };
}

export function VantiosChat({ username }: { username: string }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const threadRef = useRef<string | null>(null);
  const localIds = useRef(0);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [chipOn, setChipOn] = useState(true);
  const [fetched, setFetched] = useState<ViewChip | null>(null);
  const route = routeOf(pathname);
  const view =
    fetched && route && fetched.app === route.app && fetched.tab === route.tab ? fetched : null;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isVantiosShortcut(event)) return;
      event.preventDefault();
      setOpen((value) => !value);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const current = routeOf(pathname);
    if (!current) return;
    const { app, tab } = current;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/navigation');
        if (!res.ok) return;
        const body = (await res.json()) as {
          apps?: {
            slug: string;
            label: string;
            tabs: { slug: string; label: string; componentKey?: string | null }[];
          }[];
        };
        const found = body.apps?.find((a) => a.slug === app);
        const tabRow = found?.tabs.find((t) => t.slug === tab);
        if (cancelled) return;
        if (!found || !tabRow) {
          setFetched(null);
          return;
        }
        setFetched({
          app,
          tab,
          appLabel: found.label,
          tabLabel: tabRow.label,
          componentKey: tabRow.componentKey ?? null,
        });
        setChipOn(true);
      } catch {
        if (!cancelled) setFetched(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  useEffect(() => {
    const saved = sessionStorage.getItem('vantios-thread');
    if (!saved) return;
    threadRef.current = saved;
    let cancelled = false;
    void (async () => {
      const res = await fetch(`/api/ai/threads/${saved}`);
      if (cancelled || !res.ok) return;
      const body = (await res.json()) as {
        messages?: { id: string; role: string; content: string }[];
      };
      const restored: ChatMessage[] = (body.messages ?? [])
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({
          id: m.id,
          role: m.role as 'user' | 'assistant',
          content: m.content,
          steps: [],
        }));
      setMessages(restored);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const ensureThread = useCallback(async () => {
    if (threadRef.current) return threadRef.current;
    const res = await fetch('/api/ai/threads', { method: 'POST' });
    if (!res.ok) throw new Error('No se pudo abrir el chat');
    const body = (await res.json()) as { id: string };
    sessionStorage.setItem('vantios-thread', body.id);
    threadRef.current = body.id;
    return body.id;
  }, []);

  async function send() {
    const text = draft.trim();
    if (!text || busy) return;
    setDraft('');
    setBusy(true);
    localIds.current += 1;
    const userId = `local-${localIds.current}`;
    setMessages((prev) => [...prev, { id: userId, role: 'user', content: text, steps: [] }]);
    try {
      const id = await ensureThread();
      const context =
        chipOn && view
          ? {
              app: view.app,
              tab: view.tab,
              componentKey: view.componentKey,
            }
          : null;
      const res = await fetch(`/api/ai/threads/${id}/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, context }),
      });
      const raw = await res.text();
      if (!res.ok) throw new Error('El turno no se pudo completar');
      const runId = res.headers.get('x-run-id');
      const events = parseSse(raw);
      await play(events);
      if (runId) {
        const last = events[events.length - 1]?.id ?? '0';
        const again = await fetch(`/api/ai/threads/${id}/runs/${runId}`, {
          headers: { 'Last-Event-ID': last },
        });
        const replayed = parseSse(await again.text());
        if (replayed.length > 0) await play(replayed);
      }
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${localIds.current}`,
          role: 'assistant',
          content: 'No pude completar el turno.',
          steps: [],
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  async function play(events: ReturnType<typeof parseSse>) {
    for (const event of events) {
      const data = (event.data ?? {}) as {
        label?: string;
        call_id?: string;
        message_id?: string;
        delta?: string;
      };
      if (event.event === 'TOOL_CALL_START' && data.label) {
        setMessages((prev) => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (!last || last.role !== 'assistant') {
            next.push({
              id: data.message_id ?? `run-${event.id}`,
              role: 'assistant',
              content: '',
              steps: [{ label: data.label!, done: false }],
            });
          } else {
            last.steps = [...last.steps, { label: data.label!, done: false }];
          }
          return next;
        });
      } else if (event.event === 'TOOL_CALL_RESULT') {
        setMessages((prev) =>
          prev.map((message, index) => {
            if (index !== prev.length - 1 || message.role !== 'assistant') return message;
            const steps = message.steps.map((step, stepIndex) =>
              stepIndex === message.steps.length - 1 ? { ...step, done: true } : step,
            );
            return { ...message, steps };
          }),
        );
      } else if (event.event === 'TEXT_MESSAGE_DELTA' && data.delta) {
        const delta = data.delta;
        const messageId = data.message_id ?? `delta-${event.id}`;
        setMessages((prev) => {
          const existing = prev.find((m) => m.id === messageId);
          if (existing) {
            return prev.map((m) =>
              m.id === messageId ? { ...m, content: m.content + delta } : m,
            );
          }
          const last = prev[prev.length - 1];
          if (last?.role === 'assistant' && last.content === '') {
            return prev.map((m, i) =>
              i === prev.length - 1 ? { ...m, id: messageId, content: delta } : m,
            );
          }
          return [...prev, { id: messageId, role: 'assistant', content: delta, steps: [] }];
        });
      }
      await new Promise((resolve) => {
        requestAnimationFrame(() => resolve(null));
      });
    }
  }

  const headerView = view ? `${view.appLabel} · ${view.tabLabel}` : 'VantegrateOS';

  return (
    <>
      {open ? (
        <section
          className="vantios-panel border border-border-subtle bg-surface shadow-card"
          aria-label={ASSISTANT}
        >
          <header className="flex items-center gap-3 border-b border-border-subtle px-4 py-3">
            <Image src="/vantios/icon-light.svg" alt="" width={28} height={28} unoptimized />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-vantios-ink">{ASSISTANT}</p>
              <p className="truncate text-xs text-text-muted">{headerView}</p>
            </div>
            <button
              type="button"
              aria-label="Cerrar panel"
              className="px-2 text-lg text-text-muted"
              onClick={() => setOpen(false)}
            >
              ×
            </button>
          </header>
          <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
            {messages.length === 0 ? (
              <p className="text-sm text-text-muted">Preguntame sobre lo que estás viendo.</p>
            ) : null}
            {messages.map((message) =>
              message.role === 'user' ? (
                <div key={message.id} className="flex items-start justify-end gap-2">
                  <p className="max-w-[75%] rounded-2xl bg-surface-alt px-3 py-2 text-sm text-text-main">
                    {message.content}
                  </p>
                  <span
                    data-testid="vantios-user-avatar"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary-soft text-xs font-bold text-primary"
                  >
                    {initialsOf(username)}
                  </span>
                </div>
              ) : (
                <div key={message.id} className="space-y-1">
                  {message.steps.map((step, index) => (
                    <p
                      key={`${message.id}-${index}`}
                      className="flex items-center gap-2 text-xs text-text-muted"
                    >
                      {step.done ? (
                        <span aria-hidden="true">✓</span>
                      ) : (
                        <span className="vantios-spin" aria-hidden="true" />
                      )}
                      {step.label}
                    </p>
                  ))}
                  {message.content ? (
                    <p className="text-sm text-text-main">{message.content}</p>
                  ) : null}
                </div>
              ),
            )}
          </div>
          <form
            className="border-t border-border-subtle p-3"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            {chipOn && view ? (
              <p className="mb-2 inline-flex items-center gap-1 rounded-full border border-border-subtle px-2 py-1 text-xs text-text-muted">
                {view.appLabel} · {view.tabLabel}
                <button
                  type="button"
                  aria-label="Quitar contexto"
                  className="px-1"
                  onClick={() => setChipOn(false)}
                >
                  ×
                </button>
              </p>
            ) : null}
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              rows={2}
              placeholder="Escribí tu pregunta"
              aria-label="Mensaje para VantiOS"
              className="w-full resize-none rounded-xl border border-border-subtle bg-surface px-3 py-2 text-sm text-text-main"
            />
          </form>
        </section>
      ) : null}
      <button
        type="button"
        aria-label={open ? 'Cerrar VantiOS' : 'Abrir VantiOS'}
        aria-keyshortcuts="Meta+J Control+J"
        onClick={() => setOpen((value) => !value)}
        className={`vantios-fab fixed bottom-6 right-6 z-50 flex items-center justify-center rounded-full border border-vantios-fab-border bg-vantios-fab shadow-card${open ? ' vantios-fab-open' : ''}`}
      >
        <span className="vantios-arc pointer-events-none absolute inset-0 rounded-full border-2" />
        <Image src="/vantios/icon-light.svg" alt="" width={32} height={32} unoptimized />
      </button>
    </>
  );
}
