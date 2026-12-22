'use client';

import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { usePathname } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Bookmark, Clock, Plus, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import type {
  VantiosAttachmentConfigDto,
  VantiosRunContext,
  VantiosVisualReportDto,
  VantiosVoiceConfigDto,
} from '@vantegrate/api-types';
import { fetchAttachmentConfig } from './attachments';
import { fetchVoiceConfig } from './voice';
import { useLauncherNavigation } from '@/core/navigation/useLauncherNavigation';
import type { ViewContext } from './chatTypes';
import { Composer } from './Composer';
import { MessageRow } from './MessageRow';
import { VantiosMark, ViewIcon, viewLabel } from './parts';
import { useVantiosPrefs } from './prefs';
import { isVantiosShortcut, vantiosShortcutLabel } from './sse';
import { useSuggestions } from './suggestions';
import { useSheetDrag, useSheetEffects } from './mobileSheet';
import { useVantiosChat } from './useVantiosChat';
import {
  prefetchSavedArtifacts,
  reportSavedKey,
  useSaveVisualReportMutation,
  useSavedArtifactsQuery,
} from './savedArtifacts';
import { SavedArtifactsView, type SavedFilter } from './SavedArtifactsView';
import { VantiosQueryBoundary } from './VantiosQueryBoundary';
import { HistoryView, PrefsView } from './Views';
import './vantios.css';

const SAVE_REPORT_FAILED = 'No se pudo guardar el reporte. Probá de nuevo.';

const VisualReportModal = lazy(() =>
  import('./VisualReportModal').then((mod) => ({ default: mod.VisualReportModal })),
);

/** `data-vantios-docked` on <html> while the panel is open; vantios.css makes <main> leave room. */
export const DOCKED_ATTRIBUTE = 'data-vantios-docked';

type PanelView = 'chat' | 'saved' | 'history' | 'prefs';

function readInitialUrlState(): { view: PanelView; filter: SavedFilter; openFromUrl: boolean } {
  if (typeof window === 'undefined') {
    return { view: 'chat', filter: 'all', openFromUrl: false };
  }
  const params = new URLSearchParams(window.location.search);
  const rawView = params.get('vantiosView');
  const rawApp = params.get('vantiosApp');
  const view: PanelView = rawView === 'saved' ? 'saved' : 'chat';
  const filter: SavedFilter =
    rawApp === 'arconte' || rawApp === 'sellium' || rawApp === 'canvas' ? rawApp : 'all';
  return { view, filter, openFromUrl: view === 'saved' };
}

function syncUrlPanelState(view: PanelView, filter: SavedFilter) {
  if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') return;
  const params = new URLSearchParams(window.location.search);
  if (view === 'saved') {
    params.set('vantiosView', 'saved');
    if (filter !== 'all') params.set('vantiosApp', filter);
    else params.delete('vantiosApp');
  } else {
    params.delete('vantiosView');
    params.delete('vantiosApp');
  }
  const qs = params.toString();
  const next = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (next !== current) {
    window.history.replaceState(window.history.state, '', next);
  }
}

const SUGGESTIONS: Record<string, string[]> = {
  arconte: [
    '¿Por qué hay documentos con alertas hoy?',
    'Resumí lo que queda pendiente de aprobar',
    '¿Cuál es la tolerancia de desvío de precios?',
  ],
  sellium: [
    '¿Qué conversaciones están esperando respuesta?',
    'Resumí la actividad de hoy',
    '¿Qué pedidos siguen sin despachar?',
  ],
};
const VIEW_SUGGESTIONS = [
  '¿Qué estoy viendo en esta pantalla?',
  'Resumí lo más importante de esta vista',
  '¿Qué puedo hacer acá?',
];
const GLOBAL_SUGGESTIONS = [
  '¿Qué apps tengo disponibles?',
  '¿Cómo empiezo con VantegrateOS?',
  '¿Qué puedo preguntarte?',
];

function routeOf(pathname: string | null): { app: string; tab: string } | null {
  const parts = (pathname ?? '').split('/').filter(Boolean);
  const app = parts[0];
  const tab = parts[1];
  if (!app || !tab || app === 'setup' || app === 'inicio') return null;
  return { app, tab };
}

/** Bottom edge of the shell chrome (top bar + tab rail), so the panel starts below it. */
function chromeBottom(): number {
  const rail = document.querySelector<HTMLElement>('nav[aria-label="Pestañas de trabajo"]');
  const header = document.querySelector<HTMLElement>('header');
  const railBottom =
    rail && getComputedStyle(rail).display !== 'none' ? rail.getBoundingClientRect().bottom : 0;
  return Math.max(railBottom, header ? header.getBoundingClientRect().bottom : 0);
}

const MOBILE_QUERY = '(max-width: 639px)';

function subscribeMobile(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const list = window.matchMedia(MOBILE_QUERY);
  list.addEventListener('change', onChange);
  return () => list.removeEventListener('change', onChange);
}
const subscribeNever = () => () => {};
const readShortcutLabel = () => vantiosShortcutLabel();

const readMobile = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(MOBILE_QUERY).matches
    : false;

export interface VantiosChatProps {
  username: string;
  /** Photo of the user, same as the top bar. Falls back to the initial. */
  avatarUrl?: string;
  /** Controlled open state when AppShell coordinates mobile sheets cleanly. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** When true on mobile, AppShell renders the center trigger inside MobileBottomNav. */
  embeddedInBottomNav?: boolean;
}

export function VantiosChat(props: VantiosChatProps) {
  return (
    <VantiosQueryBoundary>
      <VantiosChatInner {...props} />
    </VantiosQueryBoundary>
  );
}

function VantiosChatInner({
  username,
  avatarUrl,
  open: controlledOpen,
  onOpenChange,
  embeddedInBottomNav = false,
}: VantiosChatProps) {
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { apps } = useLauncherNavigation();
  const [prefs, updatePrefs] = useVantiosPrefs();
  const [initialUrl] = useState(readInitialUrlState);
  const [internalOpen, setInternalOpen] = useState(initialUrl.openFromUrl);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === 'function' ? next(open) : next;
      if (!isControlled) setInternalOpen(resolved);
      onOpenChange?.(resolved);
    },
    [isControlled, onOpenChange, open],
  );
  const [panelView, setPanelView] = useState<PanelView>(initialUrl.view);
  const [savedFilter, setSavedFilter] = useState<SavedFilter>(initialUrl.filter);
  const syncedUrlOpenRef = useRef(false);
  useEffect(() => {
    if (syncedUrlOpenRef.current) return;
    syncedUrlOpenRef.current = true;
    if (isControlled && initialUrl.openFromUrl && !controlledOpen) {
      onOpenChange?.(true);
    }
  }, [controlledOpen, initialUrl.openFromUrl, isControlled, onOpenChange]);
  const mobile = useSyncExternalStore(subscribeMobile, readMobile, () => false);
  const shortcutLabel = useSyncExternalStore(subscribeNever, readShortcutLabel, () => '⌘J');
  const [chipOverride, setChipOverride] = useState<{ key: string; on: boolean } | null>(null);

  const selectPanelView = useCallback(
    (next: PanelView | ((prev: PanelView) => PanelView)) => {
      setPanelView((prev) => {
        const resolved = typeof next === 'function' ? next(prev) : next;
        syncUrlPanelState(resolved, savedFilter);
        return resolved;
      });
    },
    [savedFilter],
  );

  const selectSavedFilter = useCallback(
    (next: SavedFilter) => {
      setSavedFilter(next);
      syncUrlPanelState(panelView, next);
    },
    [panelView],
  );

  const route = routeOf(pathname);
  const routeKey = route ? `${route.app}/${route.tab}` : '';
  const view = useMemo<ViewContext | null>(() => {
    if (!route) return null;
    const app = apps.find((a) => a.NAME === route.app);
    const tab = app?.tabs.find((t) => t.SLUG === route.tab);
    if (!app || !tab) return null;
    return {
      app: route.app,
      tab: route.tab,
      appLabel: app.LABEL,
      tabLabel: tab.LABEL,
      icon: app.ICON,
      componentKey: tab.COMPONENT_KEY || null,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- route is derived from routeKey
  }, [apps, routeKey]);
  const chipOn = chipOverride && chipOverride.key === routeKey ? chipOverride.on : prefs.openWithContext;
  const chip = chipOn ? view : null;

  const chat = useVantiosChat(
    (): VantiosRunContext | null =>
      chip
        ? { app: chip.app, tab: chip.tab, ...(chip.componentKey ? { componentKey: chip.componentKey } : {}) }
        : null,
  );

  // What the backend allows for files (setting AND grant): asked each time the panel opens, so a
  // change in Setup or in Permission sets shows without reloading. Hidden until it answers yes.
  const [attachmentConfig, setAttachmentConfig] = useState<VantiosAttachmentConfigDto | null>(null);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void fetchAttachmentConfig().then((config) => {
      if (!cancelled) setAttachmentConfig(config);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // The same for voice notes (setting AND grant AND a transcription provider).
  const [voiceConfig, setVoiceConfig] = useState<VantiosVoiceConfigDto | null>(null);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void fetchVoiceConfig().then((config) => {
      if (!cancelled) setVoiceConfig(config);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const savedQuery = useSavedArtifactsQuery({ enabled: open });
  const saveMutation = useSaveVisualReportMutation();
  const savedItems = useMemo(() => savedQuery.data ?? [], [savedQuery.data]);
  const savedCount = savedItems.length;
  const savedKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const item of savedItems) {
      if (item.visualReport) keys.add(reportSavedKey(item.visualReport));
    }
    return keys;
  }, [savedItems]);
  const savingReportId = saveMutation.isPending ? (saveMutation.variables?.report.id ?? null) : null;
  const [modalState, setModalState] = useState<{
    messageId: string | null;
    report: VantiosVisualReportDto;
  } | null>(null);

  const handleSaveReport = useCallback(
    (messageId: string | null, report: VantiosVisualReportDto) => {
      const msg = messageId ? chat.messages.find((m) => m.id === messageId) : undefined;
      saveMutation.mutate({
        report,
        threadId: chat.threadId,
        messageId: msg?.serverId,
      });
    },
    [chat.messages, chat.threadId, saveMutation],
  );

  const fabRef = useRef<HTMLButtonElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const lastFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const sheetRef = useRef<HTMLElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const [portalEl, setPortalEl] = useState<HTMLElement | null>(null);
  const closeSheet = useCallback(() => setOpen(false), [setOpen]);
  const drag = useSheetDrag(sheetRef, scrimRef, closeSheet);
  // Mobile: the sheet lives in its own node under <body> so the rest of the app can go inert.
  useSheetEffects({
    mobile,
    open,
    sheetRef,
    portalEl,
    setPortalEl,
    reserveTabSpace: !embeddedInBottomNav,
  });

  // ⌘J / Ctrl+J toggles, Esc closes (or leaves history / preferences first).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isVantiosShortcut(event)) {
        event.preventDefault();
        setOpen((value) => !value);
        return;
      }
      if (event.key === 'Escape' && open && !event.defaultPrevented && !event.isComposing) {
        if (panelView !== 'chat') selectPanelView('chat');
        else setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, panelView, selectPanelView, setOpen]);

  // Focus: composer on open, back to whoever had it on close.
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const active = document.activeElement;
      lastFocusRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
      textareaRef.current?.focus();
    } else if (!open && wasOpenRef.current) {
      const target = lastFocusRef.current?.isConnected ? lastFocusRef.current : fabRef.current;
      target?.focus();
    }
    wasOpenRef.current = open;
  }, [open]);

  // Docking: <html data-vantios-docked> + the height of the shell chrome. See vantios.css.
  useEffect(() => {
    if (!open || mobile) return;
    const root = document.documentElement;
    const place = () => {
      const bottom = chromeBottom();
      if (bottom > 0) root.style.setProperty('--vantios-panel-top', `${Math.round(bottom)}px`);
    };
    root.setAttribute(DOCKED_ATTRIBUTE, 'true');
    place();
    window.addEventListener('resize', place);
    // The chrome changes without a window resize: Setup hides the tab rail, the apps show it.
    // Watch both bars (a hidden rail collapses to 0) so the top edge follows every route.
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    const rail = document.querySelector('nav[aria-label="Pestañas de trabajo"]');
    const header = document.querySelector('header');
    if (rail) observer?.observe(rail);
    if (header) observer?.observe(header);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', place);
      root.removeAttribute(DOCKED_ATTRIBUTE);
      root.style.removeProperty('--vantios-panel-top');
    };
  }, [open, mobile, pathname]);

  // Keep the newest text in view unless the person scrolled up to read.
  useEffect(() => {
    const el = logRef.current;
    if (!el) return;
    const last = chat.messages[chat.messages.length - 1];
    if (pinnedRef.current || last?.role === 'user') {
      el.scrollTop = el.scrollHeight;
      pinnedRef.current = true;
    }
  }, [chat.messages, panelView]);

  const onScroll = useCallback(() => {
    const el = logRef.current;
    if (el) pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);

  const removeChip = useCallback(() => {
    setChipOverride({ key: routeKey, on: false });
    textareaRef.current?.focus();
  }, [routeKey]);

  const decide = useCallback(
    (messageId: string, actionId: string, decision: 'confirm' | 'reject') =>
      void chat.decide(messageId, actionId, decision),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chat.decide is stable
    [chat.decide],
  );

  const appIcons = useMemo(() => Object.fromEntries(apps.map((a) => [a.NAME, a.ICON])), [apps]);
  const firstName = username.trim().split(/\s+/)[0] || username;
  const remoteSuggestions = useSuggestions(open && chip ? chip.app : null);
  const suggestions =
    remoteSuggestions ?? (chip ? (SUGGESTIONS[chip.app] ?? VIEW_SUGGESTIONS) : GLOBAL_SUGGESTIONS);
  const showWelcome = chat.messages.length === 0;

  const wrapPortal = (node: React.ReactElement) =>
    mobile && portalEl ? createPortal(node, portalEl) : node;

  return (
    <>
      {mobile ? (
        embeddedInBottomNav ? null : (
          <nav className="vantios-tabbar" aria-label="VantiOS" inert={open}>
            <button
              ref={fabRef}
              type="button"
              className="vantios-tab"
              aria-label="Abrir VantiOS"
              aria-haspopup="dialog"
              aria-controls="vantios-panel"
              aria-expanded={open}
              onClick={() => setOpen(true)}
            >
              <span className="vantios-disc">
                <VantiosMark size={52} />
              </span>
              VantiOS
            </button>
          </nav>
        )
      ) : (
      <div className="vantios-fab-wrap" inert={open}>
        <button
          ref={fabRef}
          type="button"
          className="vantios-fab"
          aria-label="Abrir VantiOS"
          aria-keyshortcuts="Meta+J Control+J"
          aria-controls="vantios-panel"
          aria-expanded={open}
          onMouseEnter={() => void prefetchSavedArtifacts(queryClient)}
          onFocus={() => void prefetchSavedArtifacts(queryClient)}
          onClick={() => setOpen(true)}
        >
          <VantiosMark size={52} />
        </button>
        <span className="vantios-fab-tip" aria-hidden="true">
          Preguntale a VantiOS<kbd className="vantios-kbd">{shortcutLabel}</kbd>
        </span>
      </div>
      )}

      {mobile && portalEl
        ? createPortal(
            <div
              ref={scrimRef}
              className="vantios-scrim"
              data-open={open ? 'true' : 'false'}
              aria-hidden="true"
            />,
            portalEl,
          )
        : null}
      {(!mobile || portalEl) && wrapPortal(
      <aside
        id="vantios-panel"
        ref={sheetRef}
        className="vantios-panel"
        aria-label="VantiOS"
        role={mobile ? 'dialog' : undefined}
        aria-modal={mobile ? true : undefined}
        data-mobile={mobile ? 'true' : undefined}
        data-open={open ? 'true' : 'false'}
        inert={!open}
        aria-hidden={!open}
      >
        {mobile ? (
          <div className="vantios-grab" data-testid="vantios-grabber" {...drag}>
            <i />
          </div>
        ) : null}
        <header className="vantios-ph">
          {mobile && panelView !== 'chat' ? (
            <button
              type="button"
              className="vantios-ib"
              aria-label="Volver a la conversación"
              onClick={() => selectPanelView('chat')}
            >
              <ArrowLeft size={18} aria-hidden="true" />
            </button>
          ) : (
            <VantiosMark size={mobile ? 40 : 34} />
          )}
          <div className="vantios-who">
            <b>VantiOS</b>
            <span className="vantios-ctx">
              <ViewIcon view={view} />
              {viewLabel(view)}
            </span>
          </div>
          <button
            type="button"
            className="vantios-ib"
            aria-label="Conversación nueva"
            title="Conversación nueva"
            disabled={chat.busy}
            onClick={() => {
              chat.newConversation();
              selectPanelView('chat');
              textareaRef.current?.focus();
            }}
          >
            <Plus size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="vantios-ib"
            aria-label="Guardados"
            title="Guardados"
            aria-pressed={panelView === 'saved'}
            onMouseEnter={() => void prefetchSavedArtifacts(queryClient)}
            onFocus={() => void prefetchSavedArtifacts(queryClient)}
            onClick={() => selectPanelView((v) => (v === 'saved' ? 'chat' : 'saved'))}
          >
            <Bookmark size={16} aria-hidden="true" />
            {savedCount > 0 ? <span className="vantios-ib-badge">{savedCount}</span> : null}
          </button>
          <button
            type="button"
            className="vantios-ib"
            aria-label="Historial"
            title="Historial"
            aria-pressed={panelView === 'history'}
            onClick={() => selectPanelView((v) => (v === 'history' ? 'chat' : 'history'))}
          >
            <Clock size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="vantios-ib"
            aria-label="Preferencias de VantiOS"
            title="Preferencias"
            aria-pressed={panelView === 'prefs'}
            onClick={() => selectPanelView((v) => (v === 'prefs' ? 'chat' : 'prefs'))}
          >
            <SlidersHorizontal size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="vantios-ib"
            aria-label="Cerrar VantiOS (Esc)"
            title="Cerrar (Esc)"
            onClick={() => setOpen(false)}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="vantios-views">
          <section
            className="vantios-view"
            aria-label="Conversación"
            hidden={panelView !== 'chat'}
            ref={logRef}
            onScroll={onScroll}
          >
            <div className="vantios-log" role="log" aria-live="polite" aria-relevant="additions">
              {showWelcome ? (
                <div className="vantios-welcome vantios-stagger">
                  <h2>Hola, {firstName}</h2>
                  <p>
                    {chip
                      ? `Te ayudo con lo que estás viendo en ${chip.tabLabel} o con cualquier app de VantegrateOS.`
                      : 'Te ayudo con cualquier app de VantegrateOS.'}
                  </p>
                  <div className="vantios-sugs">
                    {suggestions.map((text) => (
                      <button
                        key={text}
                        type="button"
                        className="vantios-sug"
                        disabled={chat.busy}
                        onClick={() => chat.send(text)}
                      >
                        <Sparkles size={16} aria-hidden="true" />
                        {text}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              {chat.messages.map((message) => (
                <MessageRow
                  key={message.id}
                  message={message}
                  username={username}
                  avatarUrl={avatarUrl}
                  showSteps={prefs.showSteps}
                  onResume={chat.resume}
                  onDecide={decide}
                  onFeedback={chat.rate}
                  savedReportKeys={savedKeys}
                  savingReportId={savingReportId}
                  onSaveReport={(mid, rep) => handleSaveReport(mid, rep)}
                  onExpandReport={(mid, rep) => setModalState({ messageId: mid, report: rep })}
                />
              ))}
            </div>
          </section>
          <section className="vantios-view" aria-label="Guardados" hidden={panelView !== 'saved'}>
            <SavedArtifactsView
              active={panelView === 'saved'}
              filter={savedFilter}
              onFilterChange={selectSavedFilter}
              onOpenReport={(report) => setModalState({ messageId: null, report })}
            />
          </section>
          <section className="vantios-view" aria-label="Historial de conversaciones" hidden={panelView !== 'history'}>
            {panelView === 'history' ? (
              <HistoryView
                currentThreadId={chat.threadId}
                appIcons={appIcons}
                busy={chat.busy}
                onDeleted={(id) => {
                  if (id === chat.threadId) chat.newConversation();
                }}
                onOpen={async (id) => {
                  const ok = await chat.loadThread(id);
                  if (ok) selectPanelView('chat');
                  return ok;
                }}
              />
            ) : null}
          </section>
          <section className="vantios-view" aria-label="Preferencias de VantiOS" hidden={panelView !== 'prefs'}>
            <PrefsView
              prefs={prefs}
              onChange={updatePrefs}
              active={panelView === 'prefs'}
              busy={chat.busy}
              onHistoryDeleted={chat.newConversation}
            />
          </section>
        </div>

        {saveMutation.isError ? (
          <p className="vantios-inline-error" role="alert">
            {SAVE_REPORT_FAILED}
          </p>
        ) : null}
        <div hidden={panelView !== 'chat'}>
          <Composer
            chip={chip}
            busy={chat.busy}
            enterSends={prefs.enterSends}
            textareaRef={textareaRef}
            onRemoveChip={removeChip}
            onSend={chat.send}
            onStop={chat.stop}
            attachments={attachmentConfig}
            voice={voiceConfig}
            threadId={chat.threadId}
            ensureThread={chat.ensureThread}
          />
        </div>
      </aside>,
      )}
      {modalState ? (
        <Suspense fallback={null}>
          <VisualReportModal
            open
            report={modalState.report}
            saved={savedKeys.has(reportSavedKey(modalState.report))}
            saving={savingReportId === modalState.report.id}
            saveError={saveMutation.isError ? SAVE_REPORT_FAILED : null}
            onClose={() => setModalState(null)}
            onSave={(rep) => handleSaveReport(modalState.messageId, rep)}
          />
        </Suspense>
      ) : null}
    </>
  );
}
