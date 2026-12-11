'use client';

/**
 * Chat dock for the price demo. Answers from the purchase-price invoices on
 * screen. It does not call the web agent.
 */

import { useEffect, useRef, useState } from 'react';
import { MessageCircle, X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { answerDemoChat } from '../lib/demoChatAnswer';
import { FOCUS } from './ui';

interface Line {
  id: string;
  text: string;
  mine: boolean;
}

export default function DemoChatDock() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scroller.current?.scrollTo?.({ top: scroller.current.scrollHeight });
  }, [lines]);

  if (pathname?.includes('/consola') || pathname?.includes('/chat-console')) return null;

  function send() {
    const text = draft.trim();
    if (!text) return;
    setLines((prev) => [
      ...prev,
      { id: `me-${prev.length}`, text, mine: true },
      { id: `bot-${prev.length}`, text: answerDemoChat(text), mine: false },
    ]);
    setDraft('');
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
              <p className="truncate text-xs text-text-muted">Precios de compra</p>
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
            {lines.length === 0 ? (
              <p className="text-sm leading-5 text-text-muted">
                Preguntá por un proveedor, un corte o la brecha de precios.
              </p>
            ) : null}
            {lines.map((line) => (
              <p
                key={line.id}
                className={[
                  'max-w-[16rem] rounded-2xl px-3 py-2 text-sm leading-5',
                  line.mine ? 'self-end bg-primary text-white' : 'self-start bg-surface-alt text-text-main',
                ].join(' ')}
              >
                {line.text}
              </p>
            ))}
          </div>

          <form
            className="flex gap-2 border-t border-border-subtle p-3"
            onSubmit={(event) => {
              event.preventDefault();
              send();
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
              className={`h-9 rounded-full bg-primary px-3 text-xs font-semibold text-white ${FOCUS}`}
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
