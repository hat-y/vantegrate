'use client';

/**
 * OpenAppsSidebar — dashboard-only left-rail of currently-open Vantegrate
 * apps.
 *
 * Renders ONLY when mounted from the dashboard page (see
 * `app/(app)/dashboard/page.tsx`). The AppShell no longer reserves a
 * global rail slot — the active-app context is surfaced through the
 * `ActiveAppBadge` next to the workspace tab bar instead.
 *
 * When the catalog has zero apps with open tabs, the component returns
 * `null` so the dashboard's main column can fill the available width
 * and the layout stays single-column for new users.
 *
 * Surfaces ONLY apps that already have at least one tab open in the
 * workspace store.
 *
 * Design contract:
 *   - Light-mode only (Sellium design system constraint).
 *   - Each row is a Link to the first tab (by SORT_ORDER) of the app —
 *     mirrors `AppLauncherGeneric`'s Salesforce-style primary action.
 *   - The dot indicator marks the row whose any tab matches the current
 *     pathname (so the user knows which app context they're in).
 *   - Iconography: `AppIcon` (size 24) for known icons; falls back to
 *     `app.LABEL[0]` (uppercase) for unknown / null ICON, identical to
 *     `AppLauncherGeneric`'s tile logic.
 *   - `buildTabHref` is used for the active-pathname check so
 *     customers/products/orders tabs at root paths (ROOT_LEVEL_SLUGS)
 *     still match correctly.
 */

import React, { useSyncExternalStore } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AppIcon } from '@/core/components/AppIcon';
import { useTabs } from '@/core/tabs/useTabs';
import {
  getNavigationSnapshot,
  getServerNavigationSnapshot,
  subscribeNavigation,
} from '@/core/navigation/navigationStore';
import {
  buildTabHref,
  hrefFor,
} from '@/core/tabs/VantegrateCatalogAdapter';
import type { NavApp } from '@/core/tabs/types';

export interface OpenAppsSidebarProps {
  className?: string;
}

/**
 * Compute the open count for an app against a set of `appName|tabSlug`
 * route keys. Mirrors the algorithm in `AppLauncher.tsx` so the badge
 * never drifts between the launcher and this sidebar.
 */
function countOpenTabs(
  app: NavApp,
  openRouteKeys: ReadonlySet<string>,
): number {
  const appName = app.NAME.toLowerCase();
  return app.tabs.filter((t) =>
    openRouteKeys.has(`${appName}|${t.SLUG.toLowerCase()}`),
  ).length;
}

/**
 * True when the current pathname matches any of the app's tab routes.
 * Uses `buildTabHref` so the comparison honors `ROOT_LEVEL_SLUGS` (the
 * customers/products/orders tabs live at `/customers`, not under
 * `/sellium/...`).
 */
function isAppActive(app: NavApp, pathname: string | null): boolean {
  if (!pathname) return false;
  return app.tabs.some(
    (tab) => buildTabHref(app.NAME, tab.SLUG) === pathname,
  );
}

/**
 * Render the row's icon slot: brand AppIcon alone when a known icon
 * resolves (no gray plate behind the mark); letter fallback keeps the
 * soft square. Mirrors AppLauncherGeneric's tile treatment.
 */
function AppTileIcon({
  app,
  active,
}: {
  app: NavApp;
  active: boolean;
}): React.ReactElement {
  const icon = app.ICON ? <AppIcon name={app.ICON} size={32} /> : null;
  if (icon) {
    return (
      <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center">
        {icon}
      </div>
    );
  }
  return (
    <div
      className={[
        'flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-sm font-bold',
        active ? 'bg-primary text-white' : 'bg-primary-soft text-primary',
      ].join(' ')}
    >
      {app.LABEL.slice(0, 1).toUpperCase()}
    </div>
  );
}

export function OpenAppsSidebar(
  props: OpenAppsSidebarProps,
): React.ReactElement | null {
  const { className } = props;
  const { state } = useTabs();
  const pathname = usePathname();

  // Pre-compute the open-tabs set, keyed by (appName|tabSlug), exactly
  // like AppLauncher.tsx — so the badge here never drifts from the
  // launcher's badge.
  const openRouteKeys = new Set<string>(
    state.tabs.map((t) => `${t.appName}|${t.tabSlug}`),
  );

  // Backend navigation (GET /api/navigation), re-rendered when the load arrives.
  const { apps } = useSyncExternalStore(
    subscribeNavigation,
    getNavigationSnapshot,
    getServerNavigationSnapshot,
  );

  // Compute per-app open counts. Apps with zero open tabs are filtered
  // out so the sidebar stays empty when nothing is open. The dashboard
  // (and any other page that mounts this component) takes the full
  // column when the rail is empty.
  const openApps = apps
    .map((app) => ({ app, openCount: countOpenTabs(app, openRouteKeys) }))
    .filter((entry) => entry.openCount > 0);

  if (openApps.length === 0) {
    return null;
  }

  return (
    <aside
      data-testid="open-apps-sidebar"
      aria-label="Aplicaciones abiertas"
      className={[
        'flex flex-col gap-2 p-3 rounded-xl border border-border-subtle bg-surface',
        className ?? '',
      ].join(' ')}
    >
      <div className="text-[10px] font-semibold text-text-muted uppercase tracking-wider px-2 py-1">
        Aplicaciones abiertas
      </div>
      <div className="flex flex-col gap-1" role="list">
        {openApps.map(({ app, openCount }) => {
          if (app.tabs.length === 0) return null;
          const firstTab = app.tabs[0];
          const href = hrefFor(app, firstTab);
          const active = isAppActive(app, pathname);
          return (
            <Link
              key={app.NAME}
              href={href}
              data-app-id={app.NAME}
              data-testid="open-apps-sidebar-row"
              {...(active ? { 'data-active': 'true' } : {})}
              aria-label={`${app.LABEL} (${openCount} de ${app.tabs.length} pestañas abiertas)`}
              className={[
                'group relative flex items-center gap-3 w-full text-left p-2 rounded-lg border transition-colors',
                active
                  ? 'bg-primary-soft border-primary'
                  : 'bg-surface border-transparent hover:border-border-subtle hover:bg-surface-alt',
              ].join(' ')}
            >
              <AppTileIcon app={app} active={active} />
              <span className="flex-1 min-w-0 font-semibold text-sm text-text-main truncate">
                {app.LABEL}
              </span>
              <span
                className="flex-shrink-0 text-[10px] font-semibold rounded-full bg-primary text-white px-1.5 py-0.5 min-w-[1.25rem] text-center"
                aria-hidden="true"
              >
                {openCount}
              </span>
              {active ? (
                <span
                  aria-label="Aplicación actual"
                  data-testid="open-apps-sidebar-active-dot"
                  className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-primary border-2 border-surface"
                />
              ) : null}
            </Link>
          );
        })}
      </div>
    </aside>
  );
}
