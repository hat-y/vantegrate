/**
 * Configuración de pestañas catalog + grant keys (Salesforce Available / Visible).
 *
 * Permission key shape (REQ-RBAC-003):
 *   tab.<app>.<tabSlug>:available | tab.<app>.<tabSlug>:visible
 *
 * Slugs are RAW (chat-console stays chat-console): Rust checks
 * `tab.{app}.{slug}` with the stored slug (core-api/src/navigation.rs), and
 * slugs are already lowercase `[a-z0-9-]`. Never map hyphens to underscores.
 */

import type { AdminAppDto } from '@vantegrate/api-types';
import type { NavApp } from '@/core/navigation/types';
import {
  extractObjectKeyFromTabId,
  makeDynamicTabId,
} from '@/core/components/navigation/mergeNav';

export type TabSettingAction = 'available' | 'visible';

export type TabCatalogEntry = {
  appName: string;
  appLabel: string;
  tabSlug: string;
  tabLabel: string;
  tabId: string;
  /** Normalized segments used in permission keys */
  permApp: string;
  permTab: string;
};

export type TabSettingRow = TabCatalogEntry & {
  available: boolean;
  visible: boolean;
};

/** Permission-key segment of a nav slug: the raw slug (no hyphen rewriting). */
export function tabPermSegment(raw: string): string {
  return raw.trim().toLowerCase();
}

export function tabGrantKey(
  appName: string,
  tabSlug: string,
  action: TabSettingAction,
): string {
  return `tab.${tabPermSegment(appName)}.${tabPermSegment(tabSlug)}:${action}`;
}

export function isTabGrantKey(key: string): boolean {
  return key.startsWith('tab.') && (key.endsWith(':available') || key.endsWith(':visible'));
}

export function buildTabCatalog(apps: ReadonlyArray<NavApp>): TabCatalogEntry[] {
  const rows: TabCatalogEntry[] = [];
  for (const app of apps) {
    for (const tab of app.tabs) {
      rows.push({
        appName: app.NAME,
        appLabel: app.LABEL,
        tabSlug: tab.SLUG,
        tabLabel: tab.LABEL,
        tabId: tab.ID,
        permApp: tabPermSegment(app.NAME),
        permTab: tabPermSegment(tab.SLUG),
      });
    }
  }
  return rows.sort((a, b) => {
    const appCmp = a.appLabel.localeCompare(b.appLabel, 'es');
    if (appCmp !== 0) return appCmp;
    return a.tabLabel.localeCompare(b.tabLabel, 'es');
  });
}

/**
 * Configuración de pestañas catalog from the admin navigation (`GET /api/v1/admin/navigation`).
 * Only active apps and active tabs (an object tab also needs an active object)
 * are listed; slugs stay raw. Object tabs carry the dynamic id of their object so
 * Configuración de objetos can pair them (`findTabsForResource`).
 */
export function buildTabCatalogFromAdminNavigation(
  apps: ReadonlyArray<AdminAppDto>,
): TabCatalogEntry[] {
  const navApps: NavApp[] = apps
    .filter((app) => app.isActive)
    .map((app) => ({
      ID: `app-${app.slug}`,
      NAME: app.slug,
      LABEL: app.label,
      ICON: app.icon ?? null,
      SORT_ORDER: app.sortOrder,
      tabs: app.tabs
        .filter((tab) => tab.isActive && tab.objectActive !== false)
        .map((tab) => ({
          ID: tab.objectApiName
            ? makeDynamicTabId(tab.objectApiName)
            : `tab-${app.slug}-${tab.slug}`,
          APP_ID: `app-${app.slug}`,
          SLUG: tab.slug,
          LABEL: tab.label,
          COMPONENT_KEY: tab.componentKey ?? '',
          SORT_ORDER: tab.sortOrder,
        })),
    }));
  return buildTabCatalog(navApps);
}

export function grantsToTabMatrix(
  grants: ReadonlyArray<string>,
  catalog: ReadonlyArray<TabCatalogEntry>,
): TabSettingRow[] {
  const set = new Set(grants);
  return catalog.map((entry) => {
    const available = set.has(
      tabGrantKey(entry.appName, entry.tabSlug, 'available'),
    );
    const visible = set.has(
      tabGrantKey(entry.appName, entry.tabSlug, 'visible'),
    );
    return {
      ...entry,
      // Visible implies Available in the UI reading of stored grants too.
      available: available || visible,
      visible,
    };
  });
}

/**
 * Convert tab matrix → grants. Visible forces Available.
 * Preserves every non-tab grant from `existingGrants`.
 */
export function tabMatrixToGrants(
  rows: ReadonlyArray<TabSettingRow>,
  existingGrants: ReadonlyArray<string> = [],
): string[] {
  const preserved = existingGrants.filter((key) => !isTabGrantKey(key));
  const next: string[] = [...preserved];
  for (const row of rows) {
    const available = row.available || row.visible;
    if (available) {
      next.push(tabGrantKey(row.appName, row.tabSlug, 'available'));
    }
    if (row.visible) {
      next.push(tabGrantKey(row.appName, row.tabSlug, 'visible'));
    }
  }
  return [...new Set(next)].sort();
}

export function userHasAnyTabGrant(
  permissions: ReadonlySet<string> | ReadonlyArray<string>,
): boolean {
  const list = permissions instanceof Set ? permissions : new Set(permissions);
  for (const key of list) {
    if (isTabGrantKey(key)) return true;
  }
  return false;
}

/** True when the user has at least one Configuración de pestañas grant for this app. */
export function userHasTabGrantForApp(
  permissions: ReadonlySet<string> | ReadonlyArray<string>,
  appName: string,
): boolean {
  const list = permissions instanceof Set ? permissions : new Set(permissions);
  const prefix = `tab.${tabPermSegment(appName)}.`;
  for (const key of list) {
    if (key.startsWith(prefix) && isTabGrantKey(key)) return true;
  }
  return false;
}

/**
 * Default-deny (Rust `tab_access`, core-api/src/navigation.rs): `available` needs
 * `tab.<app>.<slug>:available` or `:visible`. No grants → no access.
 */
export function isTabAvailable(
  permissions: ReadonlySet<string>,
  appName: string,
  tabSlug: string,
): boolean {
  return (
    permissions.has(tabGrantKey(appName, tabSlug, 'available')) ||
    permissions.has(tabGrantKey(appName, tabSlug, 'visible'))
  );
}

/** Default-deny: Default On needs `tab.<app>.<slug>:visible`. */
export function isTabVisible(
  permissions: ReadonlySet<string>,
  appName: string,
  tabSlug: string,
): boolean {
  return permissions.has(tabGrantKey(appName, tabSlug, 'visible'));
}

/**
 * Tabs whose slug or dynamic object key matches an object resource.
 * Returns at most one canonical tab so Configuración de objetos never shows
 * Clientes + customers duplicates for the same entity.
 */
export function findTabsForResource(
  catalog: ReadonlyArray<TabCatalogEntry>,
  resource: string,
  apiName?: string | null,
): TabCatalogEntry[] {
  const resourceNorm = tabPermSegment(resource);
  const apiNorm = apiName ? tabPermSegment(apiName) : null;

  const bySlug = catalog.filter(
    (t) =>
      t.permTab === resourceNorm ||
      tabPermSegment(t.tabSlug) === resourceNorm ||
      t.tabSlug === resource,
  );
  if (bySlug.length > 0) {
    // Prefer exact resource slug (customers) over near-misses.
    const exact = bySlug.find((t) => t.permTab === resourceNorm);
    return [exact ?? bySlug[0]!];
  }

  if (!apiName && !apiNorm) return [];

  const byApi = catalog.filter((t) => {
    const objectKey = extractObjectKeyFromTabId(t.tabId);
    if (!objectKey) return false;
    const keyNorm = tabPermSegment(objectKey);
    return (
      objectKey === apiName ||
      objectKey === resource ||
      (apiNorm != null && keyNorm === apiNorm) ||
      keyNorm === resourceNorm
    );
  });
  if (byApi.length === 0) return [];
  return [byApi[0]!];
}

/**
 * The screens of an object, with their object. Reading it is what gets a person into them; their
 * `:visible` key only says whether they are in the menu (core-api/src/navigation.rs `tab_access`).
 * Only the object mark of the catalogue counts (`objectApiName`, in the tab id): a tab that is merely
 * named like an object is an ordinary one for the server.
 */
export function findObjectTabs<T extends { resource: string; apiName: string | null }>(
  catalog: ReadonlyArray<TabCatalogEntry>,
  objects: ReadonlyArray<T>,
): Map<TabCatalogEntry, T> {
  const found = new Map<TabCatalogEntry, T>();
  for (const tab of catalog) {
    const key = extractObjectKeyFromTabId(tab.tabId);
    const object = key === null ? undefined : objects.find((o) => o.apiName === key || o.resource === key);
    if (object) found.set(tab, object);
  }
  return found;
}

/** Tabs that do not map to any object in the Setup catalog. */
export function findOrphanTabs(
  tabCatalog: ReadonlyArray<TabCatalogEntry>,
  objects: ReadonlyArray<{ resource: string; apiName?: string | null }>,
): TabCatalogEntry[] {
  return tabCatalog.filter(
    (t) =>
      !objects.some(
        (o) => findTabsForResource([t], o.resource, o.apiName).length > 0,
      ),
  );
}
