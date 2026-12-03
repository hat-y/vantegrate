/**
 * Resolve navigation for a given profile.
 *
 * Core no longer owns any client-specific NavApp data. The shell returns
 * an empty list. The custom side composes its own NavApp list via
 * `customNavigation()` and merges it with the dynamic tail.
 *
 * `profile` is accepted for forward-compatibility (today it's ignored,
 * but a future DB-driven implementation may filter per-profile tabs).
 */

import type { NavApp, NavProfile, NavTab } from './types';

export type { NavApp, NavProfile, NavTab };

export function resolveCoreNavigation(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _profile: NavProfile,
): NavApp[] {
  return [];
}

export function findTabInNav(
  nav: NavApp[],
  appName: string,
  tabKey: string,
): { hasAccess: boolean; tab?: NavTab } {
  const app = nav.find((a) => a.NAME.toLowerCase() === appName.toLowerCase());
  if (!app) return { hasAccess: false };
  const tab = app.tabs.find(
    (t) => t.SLUG.toLowerCase() === tabKey.toLowerCase(),
  );
  if (!tab) return { hasAccess: false };
  return { hasAccess: true, tab };
}
