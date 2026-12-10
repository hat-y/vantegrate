'use client';

import React, { forwardRef, useRef, useState } from 'react';
import { AppLauncherGeneric } from '@/core/tabs/components/AppLauncherGeneric';
import { VantegrateCatalogAdapter } from '@/core/tabs/VantegrateCatalogAdapter';
import { useTabs } from '@/core/tabs/useTabs';
import type { NavApp, TabsConfig } from '@/core/tabs/types';

export interface AppLauncherProps {
  className?: string;
  tabsConfig: TabsConfig;
  /** Apps/tabs from `GET /api/navigation` (backend-filtered). Absent → nothing shown. */
  appsOverride?: NavApp[];
  /** Spanish message when the navigation could not be loaded; shown instead of apps. */
  errorMessage?: string | null;
}

/**
 * Single-piece app launcher for the Vantegrate top bar.
 *
 * Renders the trigger button (waffle + label + chevron) and the popover
 * (Aplicaciones + apps + pestañas, all under `AppLauncherGeneric`).
 *
 * Pulls the open tabs from the workspace store so the popover can show
 * a per-app "X/Y pestañas abiertas" badge (see `useTabs().state.tabs`).
 */
export const AppLauncher = forwardRef<HTMLDivElement, AppLauncherProps>(
  function AppLauncher(props, ref) {
    const { className, tabsConfig, appsOverride, errorMessage } = props;
    const [open, setOpen] = useState(false);
    const triggerButtonRef = useRef<HTMLButtonElement>(null);
    const tabs = useTabs();
    const closeLauncher = (): void => setOpen(false);
    const toggleLauncher = (): void => setOpen((v) => !v);

    const openRouteKeys = new Set<string>(
      tabs.state.tabs.map((t) => `${t.appName}|${t.tabSlug}`),
    );

    return (
      <div ref={ref} className={['relative', className ?? ''].join(' ')}>
        <button
          ref={triggerButtonRef}
          type="button"
          aria-label="Selector de aplicación"
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={toggleLauncher}
          className="group flex items-center gap-2 px-3 py-1.5 rounded-lg border border-border-subtle bg-surface hover:bg-surface-alt hover:border-primary-soft transition-all text-sm font-semibold text-text-main shadow-sm cursor-pointer"
        >
          <svg
            className="w-4 h-4 text-primary"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z"
            />
          </svg>

          <span>Aplicaciones</span>

          <svg
            className={[
              'w-3.5 h-3.5 text-text-muted transition-transform',
              open ? 'rotate-180' : '',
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
              d="M19 9l-7 7-7-7"
            />
          </svg>
        </button>

        {errorMessage && open ? (
          <p
            role="alert"
            className="absolute left-0 top-full z-50 mt-2 w-[480px] rounded-xl border border-border-subtle bg-surface p-3.5 text-sm text-status-danger shadow-lg"
          >
            {errorMessage}
          </p>
        ) : null}

        <VantegrateCatalogAdapter
          config={tabsConfig}
          appsOverride={appsOverride}
          renderLauncher={({ apps, onPickTab, onOpenApp, onCloseApp }) => (
            <AppLauncherGeneric
              open={open}
              apps={apps}
              openRouteKeys={openRouteKeys}
              onPickTab={(app, tab) => {
                onPickTab(app, tab);
                closeLauncher();
              }}
              onOpenApp={(app) => {
                onOpenApp(app);
                closeLauncher();
              }}
              onCloseApp={onCloseApp}
              onClose={closeLauncher}
              triggerRef={triggerButtonRef}
            />
          )}
        />
      </div>
    );
  },
);
