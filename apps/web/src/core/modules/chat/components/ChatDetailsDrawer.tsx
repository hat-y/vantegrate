'use client';

/**
 * ChatDetailsDrawer — right drawer of the compact console with the tabs
 * Detalles / Resumen / Registro / Multimedia. Rendered by the thread body so it
 * has the conversation data; ChatConsoleLayout owns open/tab/focus-return.
 *
 * Detalles shows today's contact data. Resumen hosts the summarize flow and the
 * rating. Registro and Multimedia have no endpoint yet: honest empty states.
 */

import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { getChannelLabel } from '@/custom/lib/format';
import { formatMessageClock } from '@/core/modules/chat/lib/chatInterventionWindow';
import {
  useChatConsoleChrome,
  type DrawerTab,
} from './ChatConsoleChrome';
import ConversationRating from './ConversationRating';
import SummarizeButton from './SummarizeButton';

const TABS: { key: DrawerTab; label: string }[] = [
  { key: 'detalles', label: 'Detalles' },
  { key: 'resumen', label: 'Resumen' },
  { key: 'registro', label: 'Registro' },
  { key: 'multimedia', label: 'Multimedia' },
];

export interface ChatDetailsDrawerProps {
  conversationId: string;
  contactTitle: string;
  contactSubtitle: string | null;
  channel: string | null | undefined;
  isHumanInTheLoop: boolean;
  lastActivity: string | null;
  assignedUserName?: string | null;
  rating: number | null;
}

function Empty({ title, children }: { title: string; children: string }) {
  return (
    <div className="px-4 py-8 text-center text-sm text-text-muted">
      <h3 className="mb-1 text-sm font-semibold text-text-main">{title}</h3>
      {children}
    </div>
  );
}

export default function ChatDetailsDrawer(props: ChatDetailsDrawerProps) {
  const { drawerOpen, drawerTab, drawerMode, closeDrawer, setDrawerTab } =
    useChatConsoleChrome();
  const tabRefs = useRef<Partial<Record<DrawerTab, HTMLButtonElement | null>>>({});

  useEffect(() => {
    if (drawerOpen) tabRefs.current[drawerTab]?.focus();
  }, [drawerOpen, drawerTab]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      closeDrawer();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOpen, closeDrawer]);

  if (!drawerOpen) return null;

  function onTabKeyDown(e: React.KeyboardEvent) {
    const i = TABS.findIndex((t) => t.key === drawerTab);
    const delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    setDrawerTab(TABS[(i + delta + TABS.length) % TABS.length].key);
  }

  const place =
    drawerMode === 'push'
      ? 'relative w-[480px] shrink-0'
      : drawerMode === 'overlay'
        ? 'absolute bottom-2 right-2 top-2 z-50 w-[min(480px,calc(100%-1rem))] shadow-modal'
        : 'fixed inset-0 z-50';
  const touch = drawerMode === 'sheet' ? 'min-h-11' : '';

  return (
    <aside
      aria-label="Detalles de la conversación"
      data-testid="chat-details-drawer"
      className={`flex min-h-0 flex-col overflow-hidden bg-surface ${place} ${
        drawerMode === 'sheet' ? '' : 'rounded-lg border border-border-subtle shadow-card'
      }`}
    >
      <div
        className={`flex shrink-0 items-center gap-2 border-b border-border-subtle pr-1 ${
          drawerMode === 'sheet' ? 'h-14' : 'h-12'
        }`}
      >
        <div
          role="tablist"
          aria-label="Secciones del panel"
          onKeyDown={onTabKeyDown}
          className="flex h-full min-w-0 flex-1 overflow-x-auto"
        >
          {TABS.map((t) => {
            const selected = drawerTab === t.key;
            return (
              <button
                key={t.key}
                ref={(el) => {
                  tabRefs.current[t.key] = el;
                }}
                type="button"
                role="tab"
                id={`chat-tab-${t.key}`}
                aria-selected={selected}
                aria-controls="chat-drawer-panel"
                tabIndex={selected ? 0 : -1}
                onClick={() => setDrawerTab(t.key)}
                className={`h-full shrink-0 border-b-2 px-3 text-sm hover:bg-surface-alt ${touch} ${
                  selected
                    ? 'border-primary font-semibold text-text-main'
                    : 'border-transparent text-text-muted hover:text-text-main'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          aria-label="Cerrar panel"
          onClick={closeDrawer}
          className={`inline-flex items-center justify-center rounded-lg text-text-muted hover:bg-surface-alt ${
            drawerMode === 'sheet' ? 'h-11 w-11' : 'h-8 w-8'
          }`}
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <div
        id="chat-drawer-panel"
        role="tabpanel"
        aria-labelledby={`chat-tab-${drawerTab}`}
        tabIndex={0}
        className="min-h-0 flex-1 overflow-auto px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
      >
        {drawerTab === 'detalles' ? (
          <div className="flex flex-col gap-3">
            <h3 className="text-sm font-semibold">Contacto</h3>
            <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-xs leading-5 text-text-muted">Nombre</dt>
              <dd>{props.contactTitle}</dd>
              {props.contactSubtitle ? (
                <>
                  <dt className="text-xs leading-5 text-text-muted">Teléfono</dt>
                  <dd>{props.contactSubtitle}</dd>
                </>
              ) : null}
              <dt className="text-xs leading-5 text-text-muted">Canal</dt>
              <dd>{getChannelLabel(props.channel) || 'Sin canal'}</dd>
              <dt className="text-xs leading-5 text-text-muted">Atiende</dt>
              <dd>{props.isHumanInTheLoop ? 'Una persona' : 'El agente'}</dd>
              <dt className="text-xs leading-5 text-text-muted">Asignada a</dt>
              <dd>{props.assignedUserName ?? 'Sin asignar'}</dd>
              {props.lastActivity ? (
                <>
                  <dt className="text-xs leading-5 text-text-muted">Última actividad</dt>
                  <dd suppressHydrationWarning>{formatMessageClock(props.lastActivity)}</dd>
                </>
              ) : null}
            </dl>
          </div>
        ) : null}
        {drawerTab === 'resumen' ? (
          <div className="flex flex-col gap-4">
            <SummarizeButton conversationId={props.conversationId} />
            <div className="flex flex-col gap-1">
              <h3 className="text-sm font-semibold">Calificación</h3>
              <ConversationRating
                conversationId={props.conversationId}
                initialRating={props.rating}
                align="start"
              />
            </div>
          </div>
        ) : null}
        {drawerTab === 'registro' ? (
          <Empty title="Sin registro de eventos">
            Todavía no hay un registro de eventos para esta conversación.
          </Empty>
        ) : null}
        {drawerTab === 'multimedia' ? (
          <Empty title="Sin archivos">
            Las fotos, audios y documentos que mande el cliente aparecen acá.
          </Empty>
        ) : null}
      </div>
    </aside>
  );
}
