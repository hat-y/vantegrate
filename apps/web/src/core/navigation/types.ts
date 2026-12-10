/**
 * Navigation types — canonical shape for any navigation implementation.
 *
 * Why this exists:
 *   The navigation graph in this fork is composed of four NavApps
 *   (sellium, customers, products, orders). Each NavApp exposes one or
 *   more tabs identified by `SLUG` and `COMPONENT_KEY`. The runtime
 *   resolution logic in `resolveNavigation.ts` walks this shape.
 *
 *   When the nav becomes DB-driven, this file stays unchanged; only
 *   `resolveNavigation.ts` swaps the static data for a fetch.
 *
 * Why `ID` / `APP_ID` are strings (not numbers):
 *   Today the navigation is static in code; the IDs are the names of
 *   the NavApps/tabs. When the nav becomes DB-driven, the backend
 *   will assign a unique string slug (e.g. a UUID or a `app-<name>`
 *   derived stable key). Using strings from the start keeps the
 *   interface stable across the migration.
 */

export interface NavTab {
  ID: string;
  APP_ID: string;
  LABEL: string;
  COMPONENT_KEY: string;
  SORT_ORDER: number;
  SLUG: string;
  /**
   * Effective permission key required to see/open this tab
   * (e.g. `customers:read`, `tool.chat-console-read:execute`). Distinct from Configuración de pestañas
   * Available/Visible (`tab.*` grants).
   */
  REQUIRED_PERMISSION?: string;
  /**
   * Backend tab grant: `true` = `tab.<app>.<slug>:visible` (Default On, shown in the bar),
   * `false` = `:available` (Default Off, pickable in the launcher). Unset for static tabs.
   */
  DEFAULT_ON?: boolean;
  /** Object api name for object tabs (backend `objectApiName`). */
  OBJECT_API_NAME?: string;
}

export interface NavApp {
  ID: string;
  NAME: string;
  LABEL: string;
  ICON: string | null;
  SORT_ORDER: number;
  tabs: NavTab[];
}

export type NavProfile = 'admin' | 'agent' | 'user';

/**
 * Transforms a component key into a URL slug.
 * e.g., "DashboardPage" -> "dashboard", "CustomerPage" -> "customer".
 */
export function getTabSlug(componentKey: string): string {
  return componentKey.toLowerCase().replace(/page$/, '');
}
