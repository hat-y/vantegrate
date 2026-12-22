'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ChevronRight, Pin, Settings, X } from 'lucide-react';
import { TABS_CONFIG } from '@/core/tabs-config';
import { VantegrateCatalogAdapter, hrefFor } from '@/core/tabs/VantegrateCatalogAdapter';
import { NAVIGATION_ERROR_MESSAGE, useLauncherNavigation } from '@/core/navigation/useLauncherNavigation';
import { useTabs } from '@/core/tabs/useTabs';
import { useBarTabs } from '@/core/tabs/hooks/useBarTabs';
import { AppIcon } from '@/core/components/AppIcon';
import {
  iconForNavTab,
  pickMobileBarTabs,
  resolveMobileActiveApp,
} from '@/core/navigation/mobileNavHelpers';
import { menuTabs } from '@/core/navigation/menuTabs';

export interface MobileAppsDrawerProps {
  open: boolean;
  onClose: () => void;
  canManageSetup: boolean;
}

/**
 * Mobile bottom sheet (`< md`) for switching applications, opening any licensed tab
 * (including tabs that overflow the bottom bar), and jumping to Configuración.
 */
export function MobileAppsDrawer({
  open,
  onClose,
  canManageSetup,
}: MobileAppsDrawerProps) {
  const pathname = usePathname();
  const { apps: rawApps, error, refresh } = useLauncherNavigation();
  const { state } = useTabs();
  const router = useRouter();
  const openTabs = useBarTabs();
  const appLabel = (appName: string): string | undefined =>
    rawApps.length > 1
      ? rawApps.find((app) => app.NAME.toLowerCase() === appName.toLowerCase())?.LABEL
      : undefined;

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-x-0 top-14 bottom-0 z-50 flex items-end md:hidden">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Cerrar selector de aplicaciones"
        onClick={onClose}
        className="fixed inset-x-0 top-14 bottom-0 bg-text-main/35"
      />
      <section
        id="mobile-apps-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Aplicaciones"
        className="relative z-10 flex max-h-[85%] w-full flex-col overflow-hidden rounded-t-2xl border-t border-border-subtle bg-surface shadow-xl"
      >
        <div className="flex shrink-0 justify-center pt-2 pb-1" aria-hidden="true">
          <span className="h-1 w-9 rounded-full bg-border-strong" />
        </div>

        <header className="flex items-center justify-between gap-3 border-b border-border-subtle px-4 py-3">
          <div>
            <h2 className="text-base font-bold text-text-main">Aplicaciones</h2>
            <p className="text-xs text-text-muted">Cambiá de app o abrí cualquier pestaña</p>
          </div>
          <button
            type="button"
            aria-label="Cerrar aplicaciones"
            onClick={onClose}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-border-subtle bg-surface text-text-main hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-x-hidden overflow-y-auto overscroll-contain px-4 py-4 pb-[calc(5rem+env(safe-area-inset-bottom))]">
          {openTabs.items.length > 0 ? (
            <section aria-labelledby="mobile-open-tabs" className="space-y-2">
              <h3 id="mobile-open-tabs" className="text-xs font-bold uppercase tracking-wider text-text-muted">
                Pestañas abiertas
              </h3>
              <ul className="space-y-1.5">
                {openTabs.items.map((tab) => {
                  const Icon = iconForNavTab({ SLUG: tab.tabSlug, COMPONENT_KEY: tab.componentKey });
                  const app = appLabel(tab.appName);
                  return (
                    <li
                      key={tab.id}
                      className={[
                        'flex items-center rounded-xl border',
                        tab.active ? 'border-primary bg-surface-alt' : 'border-border-subtle bg-surface',
                      ].join(' ')}
                    >
                      <Link
                        href={tab.href}
                        aria-current={tab.active ? 'page' : undefined}
                        onClick={(e) => {
                          e.preventDefault();
                          openTabs.activate(tab.id);
                          router.push(tab.href);
                          onClose();
                        }}
                        className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        <Icon className="h-4 w-4 shrink-0 text-text-muted" aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span
                            className={`block truncate text-sm font-semibold ${tab.active ? 'text-primary' : 'text-text-main'}`}
                          >
                            {tab.label}
                          </span>
                          {app ? <span className="block truncate text-xs text-text-muted">{app}</span> : null}
                        </span>
                        {tab.pinned ? (
                          <Pin className="h-4 w-4 shrink-0 -rotate-45 text-primary" role="img" aria-label="Fijada" />
                        ) : null}
                      </Link>
                      {tab.closeable ? (
                        <button
                          type="button"
                          aria-label={`Cerrar ${tab.label}`}
                          onClick={() => openTabs.close(tab.id)}
                          className="grid h-11 w-11 shrink-0 place-items-center rounded-xl text-text-muted hover:bg-surface-alt hover:text-text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                        >
                          <X className="h-4 w-4" aria-hidden="true" />
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {error ? (
            <div role="alert" className="rounded-lg border border-status-danger/30 bg-surface-alt p-3 text-sm text-status-danger">
              <p>{userMessage(error, NAVIGATION_ERROR_MESSAGE)}</p>
              <button type="button" className="mt-2 font-semibold underline underline-offset-4" onClick={() => void refresh()}>
                Reintentar
              </button>
            </div>
          ) : (
            <VantegrateCatalogAdapter
              config={TABS_CONFIG}
              appsOverride={rawApps}
              renderLauncher={({ apps, onPickTab, onOpenApp }) => {
                if (apps.length === 0) {
                  return (
                    <p className="text-sm text-text-muted">
                      No hay aplicaciones habilitadas para tu usuario.
                    </p>
                  );
                }

                const activeApp = resolveMobileActiveApp(apps, pathname, state.tabs);
                const pinnedTabIds = new Set(pickMobileBarTabs(activeApp, 3).map((t) => t.ID));

                return (
                  <>
                    <div className="space-y-2">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-text-muted">
                        Tus aplicaciones
                      </h3>
                      <div className="grid grid-cols-2 gap-2.5">
                        {apps.map((app) => {
                          const isCurrent = activeApp?.ID === app.ID;
                          const hasDefaultTabs = app.tabs.some((t) => t.DEFAULT_ON === true);
                          const handleSelectApp = () => {
                            if (hasDefaultTabs) {
                              onOpenApp(app);
                            } else {
                              // Nothing opens by default: go to the first listed, or else
                              // the first reachable, screen.
                              const first = menuTabs(app)[0] ?? app.tabs[0];
                              if (first) onPickTab(app, first);
                            }
                            onClose();
                          };

                          return (
                            <button
                              key={app.ID}
                              type="button"
                              onClick={handleSelectApp}
                              className={[
                                'flex flex-col items-start gap-2 rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                                isCurrent
                                  ? 'border-primary bg-surface-alt ring-1 ring-primary'
                                  : 'border-border-subtle bg-surface hover:bg-surface-alt',
                              ].join(' ')}
                            >
                              <div className="flex w-full items-center justify-between gap-2">
                                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-primary-soft text-sm font-bold text-primary">
                                  {app.ICON ? (
                                    <AppIcon name={app.ICON} size={18} />
                                  ) : (
                                    app.LABEL.slice(0, 1).toUpperCase()
                                  )}
                                </span>
                                {isCurrent ? (
                                  <span className="rounded-full bg-primary px-2 py-0.5 text-[10px] font-bold text-surface">
                                    Activa
                                  </span>
                                ) : null}
                              </div>
                              <div className="min-w-0">
                                <span className="block truncate text-sm font-bold text-text-main">
                                  {app.LABEL}
                                </span>
                                <span className="block text-xs text-text-muted">
                                  {menuTabs(app).length}{' '}
                                  {menuTabs(app).length === 1 ? 'pestaña' : 'pestañas'}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {activeApp && menuTabs(activeApp).length > 0 ? (
                      <div className="space-y-2">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-text-muted">
                          Pestañas de {activeApp.LABEL}
                        </h3>
                        <ul className="space-y-1.5">
                          {menuTabs(activeApp).map((tab) => {
                            const href = hrefFor(activeApp, tab);
                            const isCurrentTab = pathname === href;
                            const isInBar = pinnedTabIds.has(tab.ID);
                            const Icon = iconForNavTab(tab);

                            return (
                              <li key={tab.ID}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    onPickTab(activeApp, tab);
                                    onClose();
                                  }}
                                  className={[
                                    'flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                                    isCurrentTab
                                      ? 'border-primary bg-surface-alt text-primary'
                                      : 'border-border-subtle bg-surface text-text-main hover:bg-surface-alt',
                                  ].join(' ')}
                                >
                                  <span className="flex min-w-0 items-center gap-2.5">
                                    <Icon className="h-4 w-4 shrink-0 text-text-muted" aria-hidden="true" />
                                    <span className="truncate">{tab.LABEL}</span>
                                  </span>
                                  {isInBar ? (
                                    <span className="shrink-0 rounded-full border border-border-subtle bg-background px-2 py-0.5 text-[11px] font-semibold text-text-muted">
                                      En barra
                                    </span>
                                  ) : (
                                    <ChevronRight className="h-4 w-4 shrink-0 text-text-muted" aria-hidden="true" />
                                  )}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ) : null}
                  </>
                );
              }}
            />
          )}

          {canManageSetup ? (
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-text-muted">
                Administración
              </h3>
              <Link
                href="/setup"
                onClick={onClose}
                className="flex w-full items-center justify-between gap-3 rounded-xl border border-dashed border-border-strong bg-background px-3 py-3 text-left transition-colors hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Settings className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                  <span className="min-w-0">
                    <span className="block text-sm font-bold text-text-main">Configuración</span>
                    <span className="block truncate text-xs text-text-muted">
                      Empresa, permisos, integraciones y apps
                    </span>
                  </span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-text-muted" aria-hidden="true" />
              </Link>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
