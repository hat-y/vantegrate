'use client';

/**
 * ActiveAppBadge — Salesforce-style "one app launcher open at a time" pill.
 *
 * Sits next to the workspace tab bar in AppShell's second header. Surfaces
 * the currently-active catalog app's icon + label so the user always knows
 * which app context they're in — even when the workspace tab bar is
 * scrolled, even when the catalog has many apps, and even when the user
 * navigates between them on the top bar.
 *
 * Contract:
 *   - Reads `useTabs()` for `state.tabs`.
 *   - Reads the backend navigation store (`GET /api/navigation`) to enumerate apps.
 *   - An app "has open tabs" iff at least one of its tabs is open AND
 *     non-pinned in `state.tabs` (matches the algorithm in AppLauncher
 *     and OpenAppsSidebar — `${appName.toLowerCase()}|${tab.SLUG.toLowerCase()}`).
 *   - Single-active semantics: when multiple apps have open tabs, the
 *     one whose most-recently-accessed open tab has the highest
 *     `lastAccessedAt` wins. Ties fall back to `orderForBar`'s
 *     pinned/normal order so the algorithm is deterministic.
 *   - Returns `null` when no catalog app has any open + non-pinned tab
 *     (e.g. only the pinned dashboard is open, or nothing is open).
 *   - Icon: `<AppIcon>` resolves known icons (`chat_bubble`, `arconte`,
 *     `revio`); unknown / null ICON falls back to `LABEL[0]` uppercased,
 *     identical to AppLauncherGeneric and OpenAppsSidebar.
 *   - Light-mode only (Sellium design system constraint).
 *
 * Styling: text + icon with a trailing rule separator into the tab rail —
 * same primary accent the AppLauncher and OpenAppsSidebar use for the
 * active-app signal.
 */

import React, { useSyncExternalStore } from 'react';
import { AppIcon } from '@/core/components/AppIcon';
import { useTabs } from '@/core/tabs/useTabs';
import {
  getNavigationSnapshot,
  getServerNavigationSnapshot,
  subscribeNavigation,
} from '@/core/navigation/navigationStore';
import { orderForBar } from '@/core/tabs/orderForBar';
import type { NavApp, Tab } from '@/core/tabs/types';

export interface ActiveAppBadgeProps {
  className?: string;
}

/**
 * Returns the open (non-pinned) tabs of the given app that are in
 * `state.tabs`. Mirrors the route-key algorithm used by AppLauncher
 * and OpenAppsSidebar so the badge never drifts from those surfaces.
 */
function openTabsOfApp(app: NavApp, tabs: readonly Tab[]): Tab[] {
  const appName = app.NAME.toLowerCase();
  return tabs.filter(
    (t) =>
      !t.pinned &&
      t.appName.toLowerCase() === appName &&
      app.tabs.some((nav) => nav.SLUG.toLowerCase() === t.tabSlug.toLowerCase()),
  );
}

/**
 * Pick the winning app among those that have at least one open + non-pinned
 * tab. Returns `null` when the catalog has no qualifying apps.
 *
 * Selection policy: most-recently-accessed wins. When two apps tie on
 * `lastAccessedAt`, fall back to the order `orderForBar` would produce,
 * which sorts by (pinnedAt/openedAt ASC, id ASC) — same algorithm the
 * workspace tab bar uses.
 */
function pickActiveApp(
  apps: readonly NavApp[],
  tabs: Tab[],
): NavApp | null {
  const candidates: { app: NavApp; lastAccessedAt: number }[] = [];
  for (const app of apps) {
    const open = openTabsOfApp(app, tabs);
    if (open.length === 0) continue;
    const lastAccessedAt = open.reduce(
      (max, t) => (t.lastAccessedAt > max ? t.lastAccessedAt : max),
      0,
    );
    candidates.push({ app, lastAccessedAt });
  }

  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0]!.app;

  // Sort: highest lastAccessedAt first. Ties resolved by orderForBar's
  // pinned/normal ordering — flatten candidates' open tabs through the
  // same helper, then take the candidate whose earliest-ordered open
  // tab is earliest (lower index = "more pinned/longer opened").
  const maxLastAccessedAt = candidates.reduce(
    (max, c) => (c.lastAccessedAt > max ? c.lastAccessedAt : max),
    -Infinity,
  );
  const topTier = candidates.filter(
    (c) => c.lastAccessedAt === maxLastAccessedAt,
  );

  if (topTier.length === 1) return topTier[0]!.app;

  // Tie — pick the candidate whose earliest open tab is earliest by
  // orderForBar. We use the open-tabs list, not the candidate app list,
  // because the resolved order lives in the tab store.
  const flat = orderForBar(tabs);
  const ordered = [...flat.pinned, ...flat.normal];
  const earliestIdx = (app: NavApp): number => {
    const open = openTabsOfApp(app, tabs);
    const idxs = open
      .map((t) => ordered.findIndex((x) => x.id === t.id))
      .filter((i) => i >= 0);
    return idxs.length === 0 ? Number.POSITIVE_INFINITY : Math.min(...idxs);
  };
  topTier.sort((a, b) => earliestIdx(a.app) - earliestIdx(b.app));
  return topTier[0]!.app;
}

export function ActiveAppBadge(
  props: ActiveAppBadgeProps,
): React.ReactElement | null {
  const { className } = props;
  const { state } = useTabs();

  // Backend navigation (GET /api/navigation), re-rendered when the load arrives.
  const { apps } = useSyncExternalStore(
    subscribeNavigation,
    getNavigationSnapshot,
    getServerNavigationSnapshot,
  );
  const activeApp = pickActiveApp(apps, [...state.tabs]);

  if (activeApp === null) return null;

  const icon = activeApp.ICON ? (
    <AppIcon name={activeApp.ICON} size={20} />
  ) : null;
  const fallbackLetter = activeApp.LABEL.slice(0, 1).toUpperCase();

  return (
    <div
      data-testid="active-app-badge"
      data-app-id={activeApp.NAME}
      aria-label={`Aplicación activa: ${activeApp.LABEL}`}
      className={[
        'flex items-center gap-1.5 px-1 py-1.5 text-text-main text-base whitespace-nowrap',
        className ?? '',
      ].join(' ')}
    >
      <div className="flex items-center gap-2" title={activeApp.LABEL}>
        <span className="w-6 h-6 flex items-center justify-center flex-shrink-0 text-primary">
          {icon ?? fallbackLetter}
        </span>
        <span className="truncate max-w-[120px] font-bold">{activeApp.LABEL}</span>
      </div>
      <span className="text-border-strong mx-2 font-light" aria-hidden="true">
        |
      </span>
    </div>
  );
}
