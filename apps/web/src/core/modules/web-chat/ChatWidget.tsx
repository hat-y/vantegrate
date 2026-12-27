'use client';

/**
 * The bubble and the chat panel of the public web chat (S32). It runs in a frame on the company's
 * site: it talks to that page only to say that it is ready and whether it is open.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, FormEvent, KeyboardEvent } from 'react';
import { MessageCircle, SendHorizontal, X } from 'lucide-react';
import { textOn } from './color';
import { linkParts } from './links';
import { nameProblemOf } from './name';
import { isAllowedParent } from './parent';
import { openVisitorStore, randomId, type Visitor } from './storage';
import { useThread, type Pending } from './useThread';
import type { Failure } from './api';

/** `MAX_WEB_VISITOR_NAME_CHARS` of the API. */
const MAX_NAME = 80;
/** A chat message, well under what the API takes. */
const MAX_MESSAGE = 2000;
const SOURCE = 'vantegrate-chat';

export interface ChatWidgetProps {
  channelKey: string;
  company: string;
  logoUrl: string | null;
  accentColor: string | null;
  sites: string[];
}

const subscribeNever = () => () => {};

/** The origin of the site that frames the chat, when it is one of the channel's. */
function useParentOrigin(sites: string[]): string | null {
  return useSyncExternalStore(
    subscribeNever,
    () => {
      if (window.parent === window) return null;
      const origin = new URLSearchParams(window.location.hash.slice(1)).get('o') ?? '';
      return isAllowedParent(origin, sites, process.env.NODE_ENV === 'development') ? origin : null;
    },
    () => null,
  );
}

export function ChatWidget(props: ChatWidgetProps) {
  const parent = useParentOrigin(props.sites);
  return parent ? <Chat {...props} parent={parent} /> : null;
}

const FAILURES: Record<Failure, string> = {
  closed: 'El chat no está disponible por ahora.',
  blocked: 'No podemos recibir tus mensajes por este chat.',
  session: 'Esta conversación no puede seguir desde este chat.',
  busy: 'Mandaste muchos mensajes seguidos. Esperá un momento y reintentá.',
  name: 'Revisá tu nombre.',
  refused: 'No pudimos aceptar este mensaje. Cambialo y mandalo de nuevo.',
  network: 'No se envió. Revisá tu conexión.',
};

const clock = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const day = new Intl.DateTimeFormat('es-AR', { day: '2-digit', month: '2-digit' });

function when(iso: string): string {
  const at = new Date(iso);
  const time = clock.format(at);
  return at.toDateString() === new Date().toDateString() ? time : `${day.format(at)} ${time}`;
}

const ON_ACCENT = 'bg-[var(--vg-accent)] text-[var(--vg-on-accent)]';
/** Keeps a pale accent visible as a button on white. */
const ACCENT_EDGE = 'border border-[color-mix(in_srgb,var(--vg-accent)_55%,var(--color-text-main))]';
const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus)]';
const FOCUS_ON_ACCENT = 'focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-current';
const FIELD = `w-full rounded-lg border border-border-field bg-surface px-3 py-2.5 text-base text-text-main ${FOCUS}`;

function Text({ children }: { children: string }) {
  return linkParts(children).map((part, i) =>
    part.href ? (
      <a key={i} href={part.href} target="_blank" rel="noopener noreferrer nofollow" className="underline [overflow-wrap:anywhere]">
        {part.text}
      </a>
    ) : (
      part.text
    ),
  );
}

function Bubble({ own, author, at, children }: { own: boolean; author: string; at: string; children: string }) {
  return (
    <li className={`flex flex-col gap-1 ${own ? 'items-end' : 'items-start'}`}>
      <p
        className={`max-w-[85%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-base ${
          own ? ON_ACCENT : 'bg-surface-alt text-text-main'
        }`}
      >
        <Text>{children}</Text>
      </p>
      <span className="text-xs text-text-muted">
        <span className={own ? 'sr-only' : ''}>{author}</span>
        {own ? '' : ' · '}
        <time dateTime={at}>{when(at)}</time>
      </span>
    </li>
  );
}

function Chat({ channelKey, company, logoUrl, accentColor, parent }: ChatWidgetProps & { parent: string }) {
  const store = useMemo(() => openVisitorStore(channelKey), [channelKey]);
  const [visitor, setVisitor] = useState<Visitor | null>(() => store.read());
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [nameProblem, setNameProblem] = useState('');
  const [draft, setDraft] = useState('');
  const [naming, setNaming] = useState(false);

  const save = (next: Visitor) => {
    store.write(next);
    setVisitor(next);
  };
  const thread = useThread(channelKey, visitor?.sessionId ?? null, open, (text) => {
    setDraft(text);
    setNaming(true);
    setNameProblem(nameProblemOf(visitor?.name ?? '') ?? FAILURES.name);
  });
  const asksName = !visitor || naming;

  const panel = useRef<HTMLDivElement>(null);
  const bubble = useRef<HTMLButtonElement>(null);
  const nameBox = useRef<HTMLInputElement>(null);
  const messageBox = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (event.origin !== parent || event.source !== window.parent) return;
      const data = event.data as { source?: string; type?: string; phone?: unknown } | null;
      if (data?.source === SOURCE && data.type === 'layout') setPhone(data.phone === true);
    };
    window.addEventListener('message', listen);
    window.parent.postMessage({ source: SOURCE, type: 'ready' }, parent);
    return () => window.removeEventListener('message', listen);
  }, [parent]);

  useEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    window.parent.postMessage({ source: SOURCE, type: open ? 'open' : 'closed' }, parent);
    if (!open) bubble.current?.focus();
  }, [open, parent]);

  useEffect(() => {
    if (!open) return;
    // On a phone, focusing a field raises the keyboard before anything was read.
    if (phone) panel.current?.focus();
    else (asksName ? nameBox : messageBox).current?.focus();
  }, [open, phone, asksName]);

  const lastId = thread.messages.at(-1)?.id ?? null;
  // Whatever grows the thread (a message, a failure, a notice) keeps its end in sight.
  const grown = `${thread.messages.length} ${thread.pending.map((p) => p.state).join()} ${thread.waitsForPerson} ${thread.loadFailed} ${!!thread.stop}`;
  useEffect(() => {
    const box = list.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [open, grown]);

  // What is on screen is seen: stored at once, so a reload does not mark it again.
  useEffect(() => {
    if (open && visitor && lastId) store.write({ ...visitor, seenId: lastId });
  }, [open, lastId, visitor, store]);

  const seen = thread.messages.findIndex((m) => m.id === visitor?.seenId);
  const unread = !open && thread.messages.slice(seen + 1).some((m) => m.author !== 'client');

  const theme = {
    '--vg-accent': accentColor ?? 'var(--color-primary)',
    '--vg-on-accent': accentColor ? textOn(accentColor) : 'var(--color-surface)',
  } as CSSProperties;

  const close = () => {
    if (visitor && lastId) save({ ...visitor, seenId: lastId });
    setOpen(false);
  };

  if (!open) {
    return (
      <button
        ref={bubble}
        type="button"
        style={theme}
        onClick={() => setOpen(true)}
        aria-label={unread ? `Abrir el chat con ${company}: tenés un mensaje nuevo` : `Abrir el chat con ${company}`}
        className={`fixed inset-0 flex cursor-pointer items-center justify-center rounded-full ${ON_ACCENT} ${ACCENT_EDGE} ${FOCUS_ON_ACCENT}`}
      >
        <MessageCircle aria-hidden="true" className="h-7 w-7" />
        {unread && (
          <span aria-hidden="true" className="absolute right-2 top-2 h-3.5 w-3.5 rounded-full border-2 border-surface bg-status-danger" />
        )}
      </button>
    );
  }

  const start = (event: FormEvent) => {
    event.preventDefault();
    const name = nameDraft.trim();
    const problem = name ? nameProblemOf(name) : 'Escribí tu nombre para empezar.';
    if (problem) {
      setNameProblem(problem);
      return;
    }
    setNameProblem('');
    setNaming(false);
    save({ sessionId: visitor?.sessionId ?? randomId(), seenId: visitor?.seenId ?? null, name });
  };

  const submit = () => {
    const text = draft.trim();
    if (!text || !visitor || thread.stop) return;
    thread.send(visitor.sessionId, visitor.name, text);
    setDraft('');
    messageBox.current?.focus();
  };

  const startAgain = () => {
    thread.reset();
    if (visitor) save({ name: visitor.name, sessionId: randomId(), seenId: null });
  };

  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    // Full screen on a phone: the focus stays in the chat.
    if (event.key !== 'Tab' || !phone || !panel.current) return;
    const items = [...panel.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input, textarea')];
    const edge = event.shiftKey ? items[0] : items.at(-1);
    if (document.activeElement === edge || document.activeElement === panel.current) {
      event.preventDefault();
      (event.shiftKey ? items.at(-1) : items[0])?.focus();
    }
  };

  // Why the whole chat stopped is said once, below.
  const failureText = (p: Pending) => (thread.stop ? 'No se envió.' : FAILURES[p.failure ?? 'network']);
  const canRetry = (p: Pending) => !thread.stop && p.failure !== 'refused';

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label={`Chat con ${company}`}
      aria-modal={phone || undefined}
      tabIndex={-1}
      onKeyDown={keys}
      style={theme}
      className={`fixed inset-0 flex flex-col overflow-hidden bg-surface text-text-main outline-none ${
        phone ? '' : 'rounded-xl border border-border-subtle'
      }`}
    >
      <header className={`flex shrink-0 items-center gap-3 py-2 pl-4 pr-2 ${ON_ACCENT} border-b border-border-subtle`}>
        {logoUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- public tenant logo, a BFF route
          <img src={logoUrl} alt="" className="h-9 w-auto max-w-24 shrink-0 rounded-lg bg-surface object-contain p-1" />
        )}
        <h1 className="min-w-0 flex-1 truncate font-display text-base font-semibold">{company}</h1>
        <button
          type="button"
          onClick={close}
          aria-label="Cerrar el chat"
          className={`flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg ${FOCUS_ON_ACCENT}`}
        >
          <X aria-hidden="true" className="h-5 w-5" />
        </button>
      </header>

      {asksName ? (
        <form onSubmit={start} noValidate className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-4">
          <p className="text-base">Hola. Antes de empezar, decinos cómo te llamás.</p>
          <label className="flex flex-col gap-1 text-sm font-semibold">
            Tu nombre
            <input
              ref={nameBox}
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              maxLength={MAX_NAME}
              autoComplete="given-name"
              aria-invalid={nameProblem ? true : undefined}
              aria-describedby={nameProblem ? 'vg-name-problem' : undefined}
              className={`${FIELD} font-normal`}
            />
          </label>
          {nameProblem && (
            <p id="vg-name-problem" role="alert" className="text-sm text-status-danger">{nameProblem}</p>
          )}
          <button type="submit" className={`min-h-11 cursor-pointer rounded-lg px-4 text-base font-semibold ${ON_ACCENT} ${ACCENT_EDGE} ${FOCUS}`}>
            Empezar
          </button>
        </form>
      ) : (
        <>
          <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
            <p className="mb-3 text-sm text-text-muted">Hola, {visitor.name}. Escribinos tu consulta.</p>
            <ul role="log" aria-live="polite" aria-relevant="additions" aria-label="Mensajes" className="flex flex-col gap-3">
              {thread.messages.map((m) => (
                <Bubble
                  key={m.id}
                  own={m.author === 'client'}
                  author={m.author === 'client' ? 'Vos' : m.author === 'bot' ? 'Asistente' : company}
                  at={m.createdAt}
                >
                  {m.content}
                </Bubble>
              ))}
              {thread.pending.map((p) => (
                <li key={p.id} className="flex flex-col items-end gap-1">
                  <p className={`max-w-[85%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-base ${ON_ACCENT}`}>
                    <Text>{p.text}</Text>
                  </p>
                  {p.state === 'failed' ? (
                    <span className="flex flex-wrap items-center justify-end gap-x-2 text-sm text-status-danger">
                      {failureText(p)}
                      {canRetry(p) && (
                        <button
                          type="button"
                          onClick={() => visitor && thread.retry(visitor.sessionId, visitor.name, p)}
                          className={`min-h-11 cursor-pointer px-1 font-semibold underline sm:min-h-6 ${FOCUS}`}
                        >
                          Reintentar
                        </button>
                      )}
                    </span>
                  ) : (
                    <span className="text-xs text-text-muted">
                      {p.state === 'sending' ? 'Enviando…' : <time dateTime={p.at}>{when(p.at)}</time>}
                    </span>
                  )}
                </li>
              ))}
            </ul>
            <div role="status" className="mt-3 flex flex-col gap-2 text-sm text-text-muted">
              {thread.waitsForPerson && !thread.stop && (
                <p>Te va a responder una persona. Podés cerrar el chat y volver después.</p>
              )}
              {thread.loadFailed && !thread.stop && (
                <p>
                  No pudimos traer los mensajes nuevos.{' '}
                  <button type="button" onClick={thread.reload} className={`min-h-11 cursor-pointer font-semibold underline sm:min-h-6 ${FOCUS}`}>
                    Probar de nuevo
                  </button>
                </p>
              )}
            </div>
          </div>

          <div className="shrink-0 border-t border-border-subtle p-3">
            {thread.stop ? (
              <div role="alert" className="flex flex-col items-start gap-2 text-sm">
                <p>{FAILURES[thread.stop]}</p>
                {thread.stop === 'session' && (
                  <button type="button" onClick={startAgain} className={`min-h-11 cursor-pointer rounded-lg px-4 font-semibold ${ON_ACCENT} ${ACCENT_EDGE} ${FOCUS}`}>
                    Empezar de nuevo
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="flex items-end gap-2">
                  <textarea
                    ref={messageBox}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                      e.preventDefault();
                      submit();
                    }}
                    rows={Math.min(4, draft.split('\n').length)}
                    maxLength={MAX_MESSAGE}
                    aria-label="Tu mensaje"
                    placeholder="Escribí tu mensaje"
                    className={`${FIELD} min-h-11 resize-none`}
                  />
                  <button
                    type="button"
                    onClick={submit}
                    disabled={!draft.trim()}
                    aria-label="Enviar"
                    className={`flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full disabled:cursor-default disabled:opacity-50 ${ON_ACCENT} ${ACCENT_EDGE} ${FOCUS}`}
                  >
                    <SendHorizontal aria-hidden="true" className="h-5 w-5" />
                  </button>
                </div>
                {draft.length > MAX_MESSAGE - 200 && (
                  <p className="mt-1 text-xs text-text-muted">Quedan {MAX_MESSAGE - draft.length} caracteres.</p>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
