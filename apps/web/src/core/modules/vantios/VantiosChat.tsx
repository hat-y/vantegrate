'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { usePathname } from 'next/navigation';
import { ArrowLeft, Bookmark, Clock, Plus, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import type {
  VantiosAttachmentConfigDto,
  VantiosRunContext,
  VantiosVisualQuerySpecDto,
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
import { isVantiosShortcut } from './sse';
import { useSuggestions } from './suggestions';
import { useSheetDrag, useSheetEffects } from './mobileSheet';
import { useVantiosChat } from './useVantiosChat';
import { listSavedArtifacts, queryVisualReport, saveVisualReportArtifact } from './savedArtifacts';
import { SavedArtifactsView } from './SavedArtifactsView';
import { VisualReportModal } from './VisualReportModal';
import { HistoryView, PrefsView } from './Views';
import './vantios.css';

/** `data-vantios-docked` on <html> while the panel is open; vantios.css makes <main> leave room. */
export const DOCKED_ATTRIBUTE = 'data-vantios-docked';

type PanelView = 'chat' | 'saved' | 'history' | 'prefs';

function reportKey(r: VantiosVisualReportDto): string {
  return `${r.appSlug}:${r.refreshQuery.groupBy}:${r.periodLabel}:${r.title}`;
}

function queryForPeriod(base: VantiosVisualQuerySpecDto, periodKey: string): VantiosVisualQuerySpecDto {
  if (base.source === 'sellium') {
    const months = Number.parseInt(periodKey.replace(/m$/i, ''), 10);
    return { ...base, months: Number.isFinite(months) ? months : base.months };
  }
  const days = Number.parseInt(periodKey.replace(/d$/i, ''), 10);
  return {
    ...base,
    days: Number.isFinite(days) ? days : base.days,
    from: undefined,
    to: undefined,
  };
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
const readMobile = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(MOBILE_QUERY).matches
    : false;

export interface VantiosChatProps {
  username: string;
  /** Photo of the user, same as the top bar. Falls back to the initial. */
  avatarUrl?: string;
}

export function VantiosChat({ username, avatarUrl }: VantiosChatProps) {
  const pathname = usePathname();
  const { apps } = useLauncherNavigation();
  const [prefs, updatePrefs] = useVantiosPrefs();
  const [open, setOpen] = useState(false);
  const [panelView, setPanelView] = useState<PanelView>('chat');
  const mobile = useSyncExternalStore(subscribeMobile, readMobile, () => false);
  const [chipOverride, setChipOverride] = useState<{ key: string; on: boolean } | null>(null);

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

  const [savedCount, setSavedCount] = useState<number>(0);
  const [savedKeys, setSavedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [savingReportId, setSavingReportId] = useState<string | null>(null);
  const [wideningReportId, setWideningReportId] = useState<string | null>(null);
  const [modalState, setModalState] = useState<{
    messageId: string | null;
    report: VantiosVisualReportDto;
  } | null>(null);
  const [modalLoadingPeriod, setModalLoadingPeriod] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void listSavedArtifacts()
      .then((list) => {
        if (cancelled) return;
        setSavedCount(list.length);
        const keys = new Set<string>();
        for (const item of list) {
          if (item.visualReport) keys.add(reportKey(item.visualReport));
        }
        setSavedKeys(keys);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open]);

  const handleSaveReport = useCallback(
    async (messageId: string | null, report: VantiosVisualReportDto) => {
      setSavingReportId(report.id);
      try {
        const msg = messageId ? chat.messages.find((m) => m.id === messageId) : undefined;
        await saveVisualReportArtifact(report, {
          threadId: chat.threadId,
          messageId: msg?.serverId,
        });
        setSavedKeys((prev) => new Set([...prev, reportKey(report)]));
        setSavedCount((c) => c + 1);
      } finally {
        setSavingReportId(null);
      }
    },
    [chat.messages, chat.threadId],
  );

  const handleWidenReport = useCallback(
    async (messageId: string, report: VantiosVisualReportDto, periodKey: string) => {
      setWideningReportId(report.id);
      try {
        const nextReport = await queryVisualReport(
          queryForPeriod(report.refreshQuery, periodKey),
          report.title,
        );
        chat.replaceVisualReport(messageId, report.id, nextReport);
      } finally {
        setWideningReportId(null);
      }
    },
    [chat],
  );

  const handleModalPeriodChange = useCallback(
    async (report: VantiosVisualReportDto, periodKey: string) => {
      setModalLoadingPeriod(true);
      try {
        const nextReport = await queryVisualReport(
          queryForPeriod(report.refreshQuery, periodKey),
          report.title,
        );
        setModalState((prev) => (prev ? { ...prev, report: nextReport } : prev));
        if (modalState?.messageId) {
          chat.replaceVisualReport(modalState.messageId, report.id, nextReport);
        }
      } finally {
        setModalLoadingPeriod(false);
      }
    },
    [chat, modalState?.messageId],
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
  const closeSheet = useCallback(() => setOpen(false), []);
  const drag = useSheetDrag(sheetRef, scrimRef, closeSheet);
  // Mobile: the sheet lives in its own node under <body> so the rest of the app can go inert.
  useSheetEffects({ mobile, open, sheetRef, portalEl, setPortalEl });

  // ⌘J / Ctrl+J toggles, Esc closes (or leaves history / preferences first).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isVantiosShortcut(event)) {
        event.preventDefault();
        setOpen((value) => !value);
        return;
      }
      if (event.key === 'Escape' && open && !event.defaultPrevented && !event.isComposing) {
        if (panelView !== 'chat') setPanelView('chat');
        else setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, panelView]);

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
          onClick={() => setOpen(true)}
        >
          <VantiosMark size={52} />
        </button>
        <span className="vantios-fab-tip" aria-hidden="true">
          Preguntale a VantiOS<kbd className="vantios-kbd">⌘J</kbd>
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
              onClick={() => setPanelView('chat')}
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
              setPanelView('chat');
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
            onClick={() => setPanelView((v) => (v === 'saved' ? 'chat' : 'saved'))}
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
            onClick={() => setPanelView((v) => (v === 'history' ? 'chat' : 'history'))}
          >
            <Clock size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="vantios-ib"
            aria-label="Preferencias de VantiOS"
            title="Preferencias"
            aria-pressed={panelView === 'prefs'}
            onClick={() => setPanelView((v) => (v === 'prefs' ? 'chat' : 'prefs'))}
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
                  wideningReportId={wideningReportId}
                  onSaveReport={(mid, rep) => void handleSaveReport(mid, rep)}
                  onExpandReport={(mid, rep) => setModalState({ messageId: mid, report: rep })}
                  onWidenReport={(mid, rep, p) => void handleWidenReport(mid, rep, p)}
                />
              ))}
            </div>
          </section>
          <section className="vantios-view" aria-label="Guardados" hidden={panelView !== 'saved'}>
            <SavedArtifactsView
              active={panelView === 'saved'}
              onCountChange={setSavedCount}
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
                onOpen={(id) => {
                  void chat.loadThread(id).then((ok) => {
                    if (ok) setPanelView('chat');
                  });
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
      <VisualReportModal
        open={Boolean(modalState)}
        report={modalState?.report ?? null}
        saved={modalState ? savedKeys.has(reportKey(modalState.report)) : false}
        saving={Boolean(modalState && savingReportId === modalState.report.id)}
        loadingPeriod={modalLoadingPeriod}
        onClose={() => setModalState(null)}
        onSave={(rep) => void handleSaveReport(modalState?.messageId ?? null, rep)}
        onChangePeriod={(rep, p) => void handleModalPeriodChange(rep, p)}
      />
    </>
  );
}
