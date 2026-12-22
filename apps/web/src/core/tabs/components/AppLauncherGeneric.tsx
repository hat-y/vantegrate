'use client';

import React, { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import type { NavApp, NavTab } from '../types';
import { buildTabHref } from '@/core/tabs/VantegrateCatalogAdapter';
import { AppIcon } from '@/core/components/AppIcon';
import { menuTabs } from '@/core/navigation/menuTabs';
import { Check } from 'lucide-react';

// Upstream merge tracked in openspec/changes/arconte-mvp/design.md §8 R-2.
const PLACEHOLDER_APPS: ReadonlyArray<{
  LABEL: string;
  SUBTITLE: string;
}> = [{ LABEL: 'Revio', SUBTITLE: 'Próximamente' }];

export interface AppLauncherGenericProps {
  open: boolean;
  apps: NavApp[];
  /**
   * Set of `${appName}|${tabSlug}` keys for tabs currently in the
   * workspace. Used to render the per-app "X/Y" badge and the
   * per-tab "already open" indicator in the right column.
   */
  openRouteKeys: ReadonlySet<string>;
  /**
   * Opens every tab of that app and lands on the first by SORT_ORDER.
   * Primary click on an app tile uses this (no separate "Abrir todas").
   */
  onOpenApp: (app: NavApp) => void;
  /**
   * Click the small × on a tile that has open tabs — closes every
   * non-pinned tab of that app. The launcher stays open so the user
   * can verify the count went to 0 and chain into another action.
   */
  onCloseApp: (app: NavApp) => void;
  /**
   * Click on a specific tab in the right column: opens just that one
   * tab. Secondary path when the operator wants a single pestaña.
   */
  onPickTab: (app: NavApp, tab: NavTab) => void;
  onClose: () => void;
  triggerRef?: React.RefObject<HTMLElement | null>;
  className?: string;
}

/**
 * Vantegrate-branded app launcher — two-column mega menu.
 *
 * Left: apps. Clicking an app opens all of its pestañas. Hover/focus still
 * previews the tab list on the right so the operator can open just one.
 */
export function AppLauncherGeneric(props: AppLauncherGenericProps) {
  const {
    open,
    apps,
    openRouteKeys,
    onOpenApp,
    onCloseApp,
    onPickTab,
    onClose,
    triggerRef,
    className,
  } = props;
  const panelRef = useRef<HTMLDivElement>(null);
  const pathname = usePathname();

  const currentApp =
    apps.find((app) =>
      app.tabs.some((tab) => pathname === buildTabHref(app.NAME, tab.SLUG)),
    ) ?? null;

  // User selection for the right-column preview. Defaults to the current
  // app (or the first catalog app) so pestañas are visible without hover.
  const [selectedApp, setSelectedApp] = useState<NavApp | null>(null);

  // Reset the selection when the launcher closes: compare with the previous
  // `open` during render instead of syncing in an effect.
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (!open) setSelectedApp(null);
  }

  const activeApp = !open
    ? null
    : selectedApp && apps.some((a) => a.NAME === selectedApp.NAME)
      ? selectedApp
      : (currentApp ?? apps[0] ?? null);

  useEffect(() => {
    if (!open) return;
    function handler(e: MouseEvent): void {
      const target = e.target as Node | null;
      if (!target) return;
      if (panelRef.current && panelRef.current.contains(target)) return;
      if (triggerRef?.current && triggerRef.current.contains(target)) return;
      onClose();
    }
    function keyHandler(e: KeyboardEvent): void {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    }
    document.addEventListener('mousedown', handler);
    document.addEventListener('keydown', keyHandler);
    return () => {
      document.removeEventListener('mousedown', handler);
      document.removeEventListener('keydown', keyHandler);
    };
  }, [open, onClose, triggerRef]);

  if (!open) return null;

  const isTabActive = (app: NavApp, tab: NavTab): boolean =>
    pathname === buildTabHref(app.NAME, tab.SLUG);

  const isTabOpen = (app: NavApp, tab: NavTab): boolean =>
    openRouteKeys.has(`${app.NAME.toLowerCase()}|${tab.SLUG.toLowerCase()}`);

  const openCount = (app: NavApp): number =>
    app.tabs.filter((t) => isTabOpen(app, t)).length;

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Mis aplicaciones"
      data-testid="app-launcher"
      className={[
        'absolute left-0 top-full z-50 mt-2 w-[480px] rounded-xl border border-border-subtle bg-surface shadow-lg p-3.5',
        className ?? '',
      ].join(' ')}
    >
      <div className="text-xs font-semibold text-text-muted uppercase tracking-wider px-2 py-1 mb-2">
        Mis aplicaciones
      </div>

      <div className="flex gap-3">
        <div
          role="list"
          aria-label="Aplicaciones disponibles"
          className="flex-1 min-w-0 space-y-1"
        >
          {apps.map((app) => {
            const isSelected = activeApp?.NAME === app.NAME;
            const isCurrent = currentApp?.NAME === app.NAME;
            const opened = openCount(app);
            // An open screen counts even when it is out of the menu.
            const total = app.tabs.filter((t) => t.DEFAULT_ON !== false || isTabOpen(app, t)).length;
            return (
              <div
                key={app.NAME}
                role="listitem"
                data-app-id={app.NAME}
                data-current={isCurrent ? 'true' : undefined}
                onMouseEnter={() => setSelectedApp(app)}
                onFocus={() => setSelectedApp(app)}
                onClick={() => {
                  onOpenApp(app);
                  onClose();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    const target = e.target as HTMLElement | null;
                    if (
                      target?.closest('[data-testid="app-launcher-close-app"]')
                    ) {
                      return;
                    }
                    e.preventDefault();
                    onOpenApp(app);
                    onClose();
                  }
                }}
                tabIndex={0}
                data-testid="app-launcher-tile"
                data-app-name={app.NAME}
                aria-selected={isSelected}
                title={`Abrir ${app.LABEL}`}
                className={[
                  'flex items-center gap-3 w-full text-left p-3 rounded-lg border transition-colors cursor-pointer',
                  isSelected
                    ? 'bg-primary-soft border-primary'
                    : 'bg-surface border-transparent hover:border-border-subtle hover:bg-surface-alt',
                ].join(' ')}
              >
                <div
                  className={[
                    'relative flex h-9 w-9 flex-shrink-0 items-center justify-center',
                    app.ICON
                      ? ''
                      : [
                          'rounded-lg font-bold text-sm',
                          isSelected
                            ? 'bg-primary text-white'
                            : 'bg-primary-soft text-primary',
                        ].join(' '),
                  ].join(' ')}
                >
                  {app.ICON ? (
                    <AppIcon name={app.ICON} size={36} />
                  ) : (
                    app.LABEL.slice(0, 1).toUpperCase()
                  )}
                  {isCurrent ? (
                    <span
                      aria-label="Aplicación actual"
                      data-testid="app-launcher-current-dot"
                      className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-primary border-2 border-surface"
                    />
                  ) : null}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="font-bold text-sm text-text-main truncate">
                    {app.LABEL}
                  </div>
                  <div className="text-xs text-text-muted leading-tight">
                    {opened > 0
                      ? `${opened}/${total} abiertas`
                      : 'Aplicación'}
                  </div>
                </div>
                {opened > 0 ? (
                  <span
                    className="flex-shrink-0 text-xs font-semibold rounded-full bg-primary text-white px-1.5 py-0.5 min-w-[1.25rem] text-center"
                    aria-label={`${opened} de ${total} pestañas abiertas`}
                  >
                    {opened}
                  </span>
                ) : null}
                {opened > 0 ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseApp(app);
                    }}
                    data-testid="app-launcher-close-app"
                    aria-label={`Cerrar las ${opened} pestañas de ${app.LABEL}`}
                    title={`Cerrar las ${opened} pestañas de ${app.LABEL}`}
                    className="flex-shrink-0 p-1 rounded text-text-muted hover:text-primary hover:bg-black/5 transition-colors"
                  >
                    <svg
                      className="w-3.5 h-3.5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2.5}
                      aria-hidden="true"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M6 6l12 12M18 6L6 18"
                      />
                    </svg>
                  </button>
                ) : null}
                <svg
                  className={[
                    'w-4 h-4 transition-colors flex-shrink-0',
                    isSelected ? 'text-primary' : 'text-text-muted',
                  ].join(' ')}
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M9 5l7 7-7 7"
                  />
                </svg>
              </div>
            );
          })}

          {PLACEHOLDER_APPS.map((placeholder) => (
            <div
              key={placeholder.LABEL}
              role="listitem"
              aria-disabled="true"
              data-app-id={placeholder.LABEL.toLowerCase()}
              className="flex items-center gap-3 w-full text-left p-3 rounded-lg border border-dashed border-border-subtle bg-surface-alt/40 cursor-not-allowed opacity-60"
              title={`${placeholder.LABEL}: ${placeholder.SUBTITLE}`}
            >
              <div className="w-9 h-9 rounded-lg bg-surface-alt text-text-muted flex items-center justify-center font-bold text-sm flex-shrink-0">
                {placeholder.LABEL.slice(0, 1).toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <div className="font-bold text-sm text-text-muted truncate">
                  {placeholder.LABEL}
                </div>
                <div className="text-xs text-text-muted leading-tight">
                  {placeholder.SUBTITLE}
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="w-[220px] flex-shrink-0 border-l border-border-subtle pl-3 flex flex-col min-h-[140px]">
          {activeApp ? (
            <>
              <div className="flex items-center justify-between px-2 py-1 mb-1 gap-2">
                <div className="text-xs font-semibold text-text-muted uppercase tracking-wider truncate">
                  {activeApp.LABEL}
                </div>
                {currentApp?.NAME === activeApp.NAME ? (
                  <span className="text-xs font-bold uppercase tracking-wider rounded-full bg-primary-soft text-primary px-1.5 py-0.5">
                    Actual
                  </span>
                ) : null}
              </div>
              <p className="px-2 mb-2 text-xs text-text-muted">
                {menuTabs(activeApp).length > 0
                  ? 'Abrí una pestaña, o la app completa desde la izquierda.'
                  : 'Sin pantallas en el menú.'}
              </p>
              <ul className="space-y-0.5 flex-1" data-testid="app-launcher-tabs">
                {menuTabs(activeApp).map((tab) => {
                  const active = isTabActive(activeApp, tab);
                  return (
                    <li key={tab.SLUG}>
                      <button
                        type="button"
                        onClick={() => {
                          onPickTab(activeApp, tab);
                          onClose();
                        }}
                        className={[
                          'flex items-center justify-between w-full text-left p-2 rounded-lg text-sm transition-colors',
                          active
                            ? 'bg-primary-soft text-primary font-semibold'
                            : 'text-text-main hover:bg-surface-alt',
                        ].join(' ')}
                      >
                        <span className="truncate">{tab.LABEL}</span>
                        {active ? (
                          <Check
                            className="w-3.5 h-3.5 text-primary"
                            aria-hidden="true"
                          />
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <div className="flex items-center justify-center flex-1 text-xs text-text-muted px-2 py-4 text-center">
              No hay aplicaciones disponibles.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
