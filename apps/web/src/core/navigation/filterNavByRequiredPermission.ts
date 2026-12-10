import type { NavApp, NavTab } from '@/core/navigation/types';

/**
 * Filter NavApps by each tab's REQUIRED_PERMISSION.
 *
 * - No REQUIRED_PERMISSION → keep the tab.
 * - Fail-closed: with an empty `permissions` set (still loading /me, or upstream
 *   error) every gated tab is dropped.
 * - Otherwise the user must hold the exact grant key.
 */
export function filterNavByRequiredPermission(
  apps: ReadonlyArray<NavApp>,
  permissions: ReadonlySet<string> | ReadonlyArray<string>,
): NavApp[] {
  const set =
    permissions instanceof Set ? permissions : new Set(permissions);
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
  return permissions.has(tab.REQUIRED_PERMISSION);
}
