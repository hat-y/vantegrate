'use client';

/**
 * ChatViewBar — left bar of the compact console. Open by default, foldable to
 * an icon rail (preference owned by ChatConsoleLayout). On phone it becomes a
 * row of chips with counts above the search.
 */

import {
  Bot,
  ChevronLeft,
  CheckCheck,
  ChevronRight,
  List,
  MailOpen,
  MessageCircle,
  TriangleAlert,
  UserCheck,
  UserRound,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import { useChatConsoleChrome } from './ChatConsoleChrome';
import { useChatConsoleMode } from './ChatConsoleMode';
import { ChatViewsContext } from './ChatViewsContext';
import { CONSOLE_CHOSEN, CONSOLE_HOVER, viewCount, type ChatViewKey } from './chatConsoleModel';

const VIEW_ICON: Partial<Record<ChatViewKey, LucideIcon>> = {
  all: List,
  review: TriangleAlert,
  error: TriangleAlert,
  approved: CheckCheck,
  exported: CheckCheck,
  open: MessageCircle,
  needs: TriangleAlert,
  agent: Bot,
  mine: UserCheck,
  unassigned: UserRound,
  team: Users,
  unread: MailOpen,
  closed: CheckCheck,
};

export interface ChatViewBarItem {
  key: ChatViewKey;
  label: string;
  /** `null`: no count to show. */
  count: number | null;
}

export interface ChatViewBarProps {
  views: ChatViewBarItem[];
  /** `null` while a search is active (search ignores the view). */
  current: ChatViewKey | null;
  onSelect: (key: ChatViewKey) => void;
}

export default function ChatViewBar({
  views,
  current,
  onSelect,
}: ChatViewBarProps) {
  const { breakpoint, rail, toggleRail } = useChatConsoleChrome();
  const phone = breakpoint === 'phone';
  // With the inbox wired to the API the counts come from the server (T61), not
  // from the loaded page; `null` (no number) until they arrive.
  const server = useContext(ChatViewsContext);
  const { mode } = useChatConsoleMode();
  const arconte = mode === 'arconte';
  const countOf = (v: ChatViewBarItem): number | null =>
    server ? (server.counts ? viewCount(v.key, server.counts, mode) : null) : v.count;

  // The name of a folded view, beside it: in the body, so the bar does not cut it.
  const [tip, setTip] = useState<{ label: string; top: number; left: number } | null>(null);
  const name = (button: HTMLElement, label: string) => {
    if (!rail || phone) return;
    const box = button.getBoundingClientRect();
    setTip({ label, top: box.top + box.height / 2, left: box.right + 8 });
  };

  return (
    <nav
      aria-label={arconte ? 'Vistas de Arconte' : 'Vistas de la bandeja'}
      data-rail={rail ? 'true' : 'false'}
      style={phone ? undefined : { width: rail ? 68 : 216 }}
      className={`flex shrink-0 bg-surface ${
        phone
          ? 'flex-row border-b border-border-subtle'
          : 'min-h-0 flex-col border-r border-border-subtle'
      }`}
    >
      {phone ? null : (
        <div
          className={`flex h-10 items-center border-b border-border-subtle text-xs font-medium tracking-wide text-text-muted ${
            rail ? 'justify-center' : 'justify-between pl-3 pr-2'
          }`}
        >
          {rail ? null : <span>Vistas</span>}
          <button
            type="button"
            aria-expanded={!rail}
            aria-controls="chat-views"
            aria-label={rail ? 'Mostrar barra de vistas' : 'Plegar barra de vistas'}
            title={rail ? 'Mostrar barra de vistas' : 'Plegar barra de vistas'}
            onClick={toggleRail}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-text-muted hover:bg-surface-alt"
          >
            {rail ? (
              <ChevronRight className="h-4 w-4" aria-hidden />
            ) : (
              <ChevronLeft className="h-4 w-4" aria-hidden />
            )}
          </button>
        </div>
      )}
      <ul
        id="chat-views"
        onScroll={() => setTip(null)}
        className={
          phone
            ? 'flex min-w-0 flex-1 gap-2 overflow-x-auto px-3 py-1.5'
            : `flex min-h-0 flex-col gap-0.5 overflow-auto ${rail ? 'px-1 py-2' : 'p-2'}`
        }
      >
        {views.map((v) => {
          const count = countOf(v);
          const Icon = VIEW_ICON[v.key];
          const active = current === v.key;
          return (
            <li key={v.key} className="shrink-0">
              <button
                type="button"
                aria-current={active ? 'true' : undefined}
                aria-label={count === null ? v.label : `${v.label}, ${count}`}
                // Folded, the label below says it at once: no second, slow one of the browser.
                title={rail && !phone ? undefined : v.label}
                onMouseEnter={(event) => name(event.currentTarget, v.label)}
                onFocus={(event) => name(event.currentTarget, v.label)}
                onMouseLeave={() => setTip(null)}
                onBlur={() => setTip(null)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setTip(null);
                }}
                onClick={() => onSelect(v.key)}
                className={`relative flex w-full items-center text-left text-sm ${
                  phone
                    ? 'h-11 gap-1.5 whitespace-nowrap rounded-full border px-3.5'
                    : rail
                      ? 'h-11 flex-col justify-center gap-0.5 rounded-lg'
                      : 'h-8 gap-2 rounded-lg px-2'
                } ${
                  active
                    ? `${CONSOLE_CHOSEN} ${phone ? 'border-primary' : ''}`
                    : `${CONSOLE_HOVER} ${phone ? 'border-border-strong' : ''}`
                }`}
              >
                {!phone && Icon ? <Icon className="h-4 w-4 shrink-0" aria-hidden /> : null}
                {rail ? null : <span className="min-w-0 flex-1 truncate">{v.label}</span>}
                <span
                  aria-hidden
                  className={`inline-block text-xs font-semibold tabular-nums ${
                    rail ? 'text-center' : 'min-w-6 text-right'
                  } ${active ? 'text-primary' : 'text-text-muted'}`}
                >
                  {count === null ? (server?.countsFailed || server?.loadFailed ? '—' : '\u00a0') : count}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {tip && rail && !phone
        ? createPortal(
            <span
              role="tooltip"
              style={{ top: tip.top, left: tip.left }}
              className="pointer-events-none fixed z-[60] -translate-y-1/2 whitespace-nowrap rounded-md bg-text-main px-2 py-1 text-xs font-semibold text-surface shadow-md"
            >
              {tip.label}
            </span>,
            document.body,
          )
        : null}
      {phone || rail ? null : (
        <p className="mt-auto border-t border-border-subtle px-3 py-2 text-xs text-text-muted">
          {arconte
            ? 'Conteos de las conversaciones con documentos.'
            : server
              ? 'Conteos de las conversaciones abiertas.'
              : 'Conteos de las conversaciones cargadas.'}
        </p>
      )}
    </nav>
  );
}
