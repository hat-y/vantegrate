import type { NavApp, NavTab } from '@/core/navigation/types';

/**
 * Filter NavApps by each tab's REQUIRED_PERMISSION.
 *
 * - No REQUIRED_PERMISSION → keep the tab.
 * - Fail-open when `permissions` is empty (still loading /me, or upstream
 *   error) so the launcher does not flash empty.
 * - Otherwise the user must hold the exact grant key.
 */
export function filterNavByRequiredPermission(
  apps: ReadonlyArray<NavApp>,
  permissions: ReadonlySet<string> | ReadonlyArray<string>,
): NavApp[] {
  const set =
    permissions instanceof Set ? permissions : new Set(permissions);
  if (set.size === 0) {
    return apps.map((app) => ({
      ...app,
      tabs: app.tabs.map((t) => ({ ...t })),
    }));
  }

  return apps
    .map((app) => ({
      ...app,
      tabs: app.tabs.filter((tab) => tabAllowedByRequiredPermission(tab, set)),
    }))
    .filter((app) => app.tabs.length > 0);
}

export function tabAllowedByRequiredPermission(
  tab: Pick<NavTab, 'REQUIRED_PERMISSION'>,
  permissions: ReadonlySet<string>,
): boolean {
  if (!tab.REQUIRED_PERMISSION) return true;
  if (permissions.size === 0) return true; // fail-open
  return permissions.has(tab.REQUIRED_PERMISSION);
}
