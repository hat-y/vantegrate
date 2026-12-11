'use client';

/**
 * A mock chat dock on the app shell. It does not call a model: the threads are the
 * example people who already sent an invoice, and a typed line gets a fixed reply.
 */

import { useState } from 'react';
import { MessageCircle, X } from 'lucide-react';
import { usePathname } from 'next/navigation';
import ChannelGlyph from '@/core/modules/chat/components/ChannelGlyph';
import { NO_FILTERS } from '../lib/console';
import { demoConsolePage, demoDocuments, demoMessages } from '../lib/demoConsole';
import { formatMoney } from '../lib/format';
import { FOCUS } from './ui';

interface LocalLine {
  id: string;
  text: string;
  mine: boolean;
}

const CHANNEL: Record<string, string> = {
  Whatsapp: 'WhatsApp',
  Email: 'Correo',
  Web: 'Web',
};

function clock(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)} · ${iso.slice(11, 16)}`;
}

export default function DemoChatDock() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [local, setLocal] = useState<LocalLine[]>([]);
  const people = demoConsolePage('all', NO_FILTERS).conversations;

  if (pathname?.includes('/consola') || pathname?.includes('/chat-console')) return null;

  const active = people.find((row) => row.id === activeId) ?? null;
  const messages = active ? (demoMessages(active.id)?.messages ?? []) : [];
  const document = active ? demoDocuments(active.id)?.documents[0] : undefined;

  function send() {
    const text = draft.trim();
    if (!text || !active) return;
    const code = active.latestDocument?.code;
    setLocal((lines) => [
      ...lines,
      { id: `me-${lines.length}`, text, mine: true },
      {
        id: `bot-${lines.length}`,
        text: code
          ? `Quedó anotado sobre ${code}. La factura sigue en la base.`
          : 'Quedó anotado.',
        mine: false,
      },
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
              <p className="truncate font-display text-sm font-semibold">
                {active?.displayName ?? 'Chat'}
              </p>
              <p className="truncate text-xs text-text-muted">
                {active ? (CHANNEL[active.channel] ?? active.channel) : 'Facturas que ya llegaron'}
              </p>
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

          {active ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setActiveId(null);
                  setLocal([]);
                  setDraft('');
                }}
                className={`border-b border-border-subtle px-4 py-2 text-left text-xs font-semibold text-primary ${FOCUS}`}
              >
                Todas las conversaciones
              </button>
              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3">
                {messages.map((message) => (
                  <div key={message.id} className={message.isInbound ? 'self-start' : 'self-end'}>
                    <p
                      className={[
                        'max-w-[16rem] rounded-2xl px-3 py-2 text-sm leading-5',
                        message.isInbound ? 'bg-surface-alt text-text-main' : 'bg-primary text-white',
                      ].join(' ')}
                    >
                      {message.text}
                    </p>
                    {message.isInbound && document ? (
                      <p className="mt-1 max-w-[16rem] rounded-lg border border-border-subtle px-2 py-1.5 text-xs leading-4 text-text-muted">
                        <span className="font-semibold text-text-main">{document.code}</span>
                        {' · '}
                        {document.supplierName}
                        {' · '}
                        {formatMoney(document.totalAmount, document.currency)}
                      </p>
                    ) : null}
                  </div>
                ))}
                {local.map((line) => (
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
            </>
          ) : (
            <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-2">
              {people.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    onClick={() => setActiveId(row.id)}
                    className={`flex w-full items-start gap-3 rounded-xl px-2 py-2 text-left hover:bg-surface-alt ${FOCUS}`}
                  >
                    <ChannelGlyph channel={row.channel} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-sm font-semibold">{row.displayName}</span>
                        <span className="shrink-0 text-[10px] text-text-muted">
                          {row.lastMessageDate ? clock(row.lastMessageDate) : ''}
                        </span>
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-text-muted">{row.lastMessagePreview}</span>
                      {row.latestDocument ? (
                        <span className="mt-1 block truncate text-[11px] font-semibold text-primary">
                          {row.latestDocument.code} · {row.latestDocument.supplierName}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      <button
        type="button"
        aria-label={open ? 'Cerrar chat' : 'Abrir chat'}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={`relative grid size-14 place-items-center rounded-full bg-primary text-white shadow-card ${FOCUS}`}
      >
        {open ? <X className="size-6" aria-hidden="true" /> : <MessageCircle className="size-6" aria-hidden="true" />}
        {open ? null : (
          <span className="absolute -right-0.5 -top-0.5 grid size-5 place-items-center rounded-full bg-status-danger text-[10px] font-bold text-white">
            {people.length}
          </span>
        )}
      </button>
    </div>
  );
}
