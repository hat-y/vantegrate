'use client';

import React, { useMemo } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useTabs } from '@/core/tabs/useTabs';
import { orderForBar } from '@/core/tabs/orderForBar';
import type { NavApp, NavTab, Tab, TabsConfig } from '@/core/tabs/types';
import { filterNavByAppAccess } from '@/core/navigation/filterNavByAppAccess';
import { filterNavByTabSettings } from '@/core/navigation/filterNavByTabSettings';
import { filterNavByRequiredPermission } from '@/core/navigation/filterNavByRequiredPermission';

/**
 * Apps whose tab URL lives at the root (`/<slug>`) instead of under the
 * app prefix (`/<appName>/<slug>`). Currently unused — CRM object tabs
 * use redirects into `/sellium/...` routes. Workspace tabs (chat-console,
 * comparator) keep `/<appName>/<slug>` because their page modules live
 * `app/(app)/sellium/...`. Workspace tools that moved to Setup (e.g.
 * A/B Benchmark) are not NavApp tabs.
 */
export const ROOT_LEVEL_SLUGS = new Set<string>();

/**
 * Build the URL for a tab given only its app+slug pair. Used both by the
 * launcher (when calling `openTabOrFocus`) and by `AppShell` (when
 * computing which workspace tab is "active" for highlighting). Keeping a
 * single canonical implementation ensures the URL the launcher navigates
 * to matches the URL `AppShell` uses for the `active` highlight check.
 */
export function buildTabHref(appName: string, tabSlug: string): string {
  if (ROOT_LEVEL_SLUGS.has(tabSlug.toLowerCase())) {
    return `/${tabSlug.toLowerCase()}`;
  }
  return `/${appName.toLowerCase()}/${tabSlug.toLowerCase()}`;
}

export function hrefFor(app: NavApp, tab: NavTab): string {
  return buildTabHref(app.NAME, tab.SLUG);
}

/**
 * Canonical dashboard href. The pinned Dashboard tab in the store
 * (see `src/custom/tabs-config.ts`) carries appName='core' and
 * tabSlug='dashboard', which `buildTabHref` would render as
 * `/core/dashboard`. The actual route is `/dashboard`
 * (defined by `app/(app)/dashboard/page.tsx`), so any fallback that
 * lands on the dashboard must use this canonical href — otherwise
 * the dynamic `[appName]/[tabKey]` page receives the request and
 * 404s.
 */
export const DASHBOARD_HREF = '/dashboard';

/**
 * Resolve the canonical href for a given tab. Currently identical to
 * `buildTabHref` except for the dashboard pinned tab, which always
 * resolves to `/dashboard` regardless of its stored appName/tabSlug.
 */
function canonicalHrefForTab(t: Tab): string {
  if (t.tabSlug === 'dashboard') {
    return DASHBOARD_HREF;
  }
  return buildTabHref(t.appName, t.tabSlug);
}

/**
 * Compute the fallback href to navigate to after a bulk app close
 * (`VantegrateCatalogAdapter.onCloseApp`). Returns the first remaining
 * tab in bar order (pinned block first, normal block after, both
 * stable by id) whose canonical href is not in `closingHrefs`. If no
 * surviving tab is eligible — or `remaining` is empty — returns
 * `/dashboard`.
 *
 * `closingHrefs` may contain entries produced by either `buildTabHref`
 * (e.g. `/core/dashboard`) or the canonical mapping (e.g. `/dashboard`);
 * the helper normalizes them so membership checks work either way.
 *
 * Notes:
 *  - Bulk-close semantics, not individual-close: the helper does NOT
 *    try to find a next-or-previous neighbor relative to a single
 *    closed tab. AppShell's individual-close handler keeps its own
 *    in-line policy and is not refactored to use this helper.
 *  - The dashboard pinned tab always maps to `/dashboard` so the
 *    user lands on the canonical route, never `/core/dashboard`.
 */
export function pickCloseFallbackHref(
  closingHrefs: ReadonlySet<string>,
  remaining: Tab[],
): string {
  const { pinned, normal } = orderForBar(remaining);
  const ordered = [...pinned, ...normal];
  for (const t of ordered) {
    const href = canonicalHrefForTab(t);
    if (!closingHrefs.has(href) && !closingHrefs.has(buildTabHref(t.appName, t.tabSlug))) {
      return href;
    }
  }
  return DASHBOARD_HREF;
}

/**
 * Renders the app catalog the launcher surfaces. Today there is a single
 * NavApp (sellium); the adapter still iterates generically so adding more
 * apps is a navigation-config change, not a launcher change.
 *
 * The launcher surfaces **tabs**, not just apps: clicking a tab opens
 * the workspace tab and navigates to its URL. The launcher also exposes
 * an "Abrir todas" action per app that bulk-opens every tab of that
 * app in a single gesture.
 */
export interface LauncherRenderProps {
  apps: NavApp[];
  /** Open the route for one tab and add it to the workspace. */
  onPickTab: (app: NavApp, tab: NavTab) => void;
  /** Open every tab of an app at once; navigates to the first by SORT_ORDER. */
  onOpenApp: (app: NavApp) => void;
  /** Close every non-pinned tab that belongs to the given app. */
  onCloseApp: (app: NavApp) => void;
  onClose: () => void;
}

export interface VantegrateCatalogAdapterProps {
  config: TabsConfig;
  renderLauncher: (props: LauncherRenderProps) => React.ReactNode;
  /**
   * Optional dynamic nav (static + custom objects). When omitted, uses
   * `config.catalog('admin').apps`.
   */
  appsOverride?: NavApp[];
  /** Effective permission keys for Tab Settings + requiredPermission filtering. */
  permissions?: ReadonlySet<string> | ReadonlyArray<string>;
}

export function VantegrateCatalogAdapter(props: VantegrateCatalogAdapterProps) {
  const { config, renderLauncher, appsOverride, permissions = [] } = props;
  const { openTabOrFocus, openAppTabs, closeAppTabs, state } = useTabs();
  const router = useRouter();
  const pathname = usePathname();

  const apps = useMemo<NavApp[]>(() => {
    const source = appsOverride ?? config.catalog('admin').apps;
    const byApp = filterNavByAppAccess(source, permissions);
    const byFeature = filterNavByRequiredPermission(byApp, permissions);
    return filterNavByTabSettings(byFeature, permissions, 'available');
  }, [appsOverride, config, permissions]);

  const onPickTab = (app: NavApp, tab: NavTab): void => {
    // 1) Register/focus the tab in the workspace store. The reducer's
    // `sameRoute` check reuses the existing tab instead of creating a
    // duplicate when one already exists for this (appName, tabSlug).
    openTabOrFocus({
      kind: 'route-resolved',
      appName: app.NAME.toLowerCase(),
      tabSlug: tab.SLUG,
      componentKey: tab.COMPONENT_KEY,
      label: tab.LABEL,
      pinned: false,
    });
    // 2) Client-side navigation. `router.push` avoids the full-page
    // reload that `window.location.href` triggers — a reload would
    // re-mount the workspace from localStorage and lose scroll/state.
    router.push(hrefFor(app, tab));
  };

  /**
   * Bulk-open: Visible tabs only (Salesforce default-on).
   * Available-only stay pickable in the launcher. Fail-open (no tab.*
   * grants) opens every tab of the app via the filter helper.
   */
  const onOpenApp = (app: NavApp): void => {
    const byApp = filterNavByAppAccess([app], permissions);
    const byFeature = filterNavByRequiredPermission(byApp, permissions);
    const tabsToOpen =
      filterNavByTabSettings(byFeature, permissions, 'visible')[0]?.tabs ?? [];
    if (tabsToOpen.length === 0) return;
    const inputs = tabsToOpen.map((tab) => ({
      kind: 'route-resolved' as const,
      appName: app.NAME.toLowerCase(),
      tabSlug: tab.SLUG,
      componentKey: tab.COMPONENT_KEY,
      label: tab.LABEL,
      pinned: false,
    }));
    openAppTabs(inputs);
    const firstTab = tabsToOpen[0];
    if (firstTab) {
      router.push(hrefFor(app, firstTab));
    }
  };

  // No-op close handler kept for API symmetry with the launcher dialog
  // (Escape, click-outside). The compact launcher has no transient state
  // to reset.
  const onClose = (): void => {};

  /**
   * Close every non-pinned tab of the given app. The launcher stays
   * open so the user can verify the count badge went to 0 (or chain
   * into opening another app). Pinned tabs are skipped — same rule
   * as the dispatcher's `closeAppTabs`.
   *
   * Route-awareness: if the current URL belongs to one of the tabs we
   * just closed, navigate to a safe fallback so the URL doesn't stay
   * stranded on a route whose tab no longer exists. Unrelated active
   * routes are left untouched. The fallback semantics live in
   * `pickCloseFallbackHref`.
   */
  const onCloseApp = (app: NavApp): void => {
    const appName = app.NAME.toLowerCase();

    // Snapshot the tabs we're about to close so we can compute
    // navigation against the pre-close state. closeAppTabs itself
    // dispatches CLOSE for each, mutating state.tabs in place.
    const closingTabs = state.tabs.filter(
      (t) => t.appName === appName && !t.pinned,
    );
    // Use the canonical href mapping so the dashboard pinned tab's
    // href is normalized to '/dashboard' (not '/core/dashboard')
    // and matches what `pickCloseFallbackHref` produces.
    const closingHrefs = new Set(
      closingTabs.map((t) => canonicalHrefForTab(t)),
    );

    closeAppTabs(appName);

    // If the active route isn't one of the closing tabs, leave
    // navigation alone — the user is on a tab that survives the bulk
    // close, or on a route unrelated to this app.
    if (!pathname || !closingHrefs.has(pathname)) return;

    const remaining = state.tabs.filter(
      (t) => !closingHrefs.has(canonicalHrefForTab(t)),
    );
    const fallbackHref = pickCloseFallbackHref(closingHrefs, remaining);
    router.push(fallbackHref);
  };

  return (
    <>{renderLauncher({ apps, onPickTab, onOpenApp, onCloseApp, onClose })}</>
  );
}
