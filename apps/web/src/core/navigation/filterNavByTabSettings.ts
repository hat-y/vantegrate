import type { NavApp } from '@/core/navigation/types';
import {
  isTabAvailable,
  isTabVisible,
} from '@/core/setup/permissions/tabCatalog';

export type TabNavFilterMode = 'available' | 'visible';

/**
 * Filter NavApps by Configuración de pestañas grants (`tab.<app>.<slug>:available|visible`).
 *
 * Default-deny like Rust: a tab stays only with its own grant (`available` accepts
 * `:available` or `:visible`; `visible` needs `:visible`). An empty set, or grants of
 * other tabs only, yields nothing; apps left without tabs are dropped.
 */
export function filterNavByTabSettings(
  apps: ReadonlyArray<NavApp>,
  permissions: ReadonlySet<string> | ReadonlyArray<string>,
  mode: TabNavFilterMode = 'available',
): NavApp[] {
  const set =
    permissions instanceof Set ? permissions : new Set(permissions);
  const check = mode === 'visible' ? isTabVisible : isTabAvailable;
  return apps
    .map((app) => ({
      ...app,
      tabs: app.tabs
        .filter((tab) => check(set, app.NAME, tab.SLUG))
        .map((t) => ({ ...t })),
    }))
    .filter((app) => app.tabs.length > 0);
}
