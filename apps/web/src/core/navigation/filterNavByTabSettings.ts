import type { NavApp } from '@/core/navigation/types';
import {
  isTabAvailable,
  isTabVisible,
  userHasAnyTabGrant,
} from '@/core/setup/permissions/tabCatalog';

export type TabNavFilterMode = 'available' | 'visible';

/**
 * Filter NavApps by Tab Settings grants.
 *
 * Fail-open:
 * - If the user has no `tab.*` grants at all, return apps unchanged
 *   (pre-Tab-Settings deployments keep working).
 * - If the user has tab grants for some apps but none for a given app,
 *   keep that app's tabs (configuring Sellium must not hide Arconte).
 */
export function filterNavByTabSettings(
  apps: ReadonlyArray<NavApp>,
  permissions: ReadonlySet<string> | ReadonlyArray<string>,
  mode: TabNavFilterMode = 'available',
): NavApp[] {
  const set =
    permissions instanceof Set ? permissions : new Set(permissions);
  if (!userHasAnyTabGrant(set)) {
    return apps.map((app) => ({
      ...app,
      tabs: app.tabs.map((t) => ({ ...t })),
    }));
  }

  const check = mode === 'visible' ? isTabVisible : isTabAvailable;
  return apps
    .map((app) => ({
      ...app,
      tabs: app.tabs.filter((tab) => check(set, app.NAME, tab.SLUG)),
    }))
    .filter((app) => app.tabs.length > 0);
}
