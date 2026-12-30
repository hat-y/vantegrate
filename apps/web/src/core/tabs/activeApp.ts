'use client';

/** The app on screen: one rule for the badge beside the tabs and for the tabs themselves. */

import { useSyncExternalStore } from 'react';
import {
  getNavigationSnapshot,
  getServerNavigationSnapshot,
  subscribeNavigation,
} from '@/core/navigation/navigationStore';
import { orderForBar } from '@/core/tabs/orderForBar';
import type { NavApp, Tab } from '@/core/tabs/types';
import { useTabs } from '@/core/tabs/useTabs';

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

/** The apps of the person, as `GET /api/navigation` lists them. */
export function useNavigationApps(): readonly NavApp[] {
  return useSyncExternalStore(subscribeNavigation, getNavigationSnapshot, getServerNavigationSnapshot).apps;
}

export function useActiveApp(): NavApp | null {
  const { state } = useTabs();
  return pickActiveApp(useNavigationApps(), [...state.tabs]);
}
