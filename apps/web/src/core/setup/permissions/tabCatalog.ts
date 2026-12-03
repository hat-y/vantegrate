/**
 * Tab Settings catalog + grant keys (Salesforce Available / Visible).
 *
 * Permission key shape (REQ-RBAC-003):
 *   tab.<app>.<tabSlug>:available | tab.<app>.<tabSlug>:visible
 *
 * Slugs with hyphens (chat-console) normalize to underscores (chat_console).
 */

import type { NavApp } from '@/core/navigation/types';
import { extractObjectKeyFromTabId } from '@/core/components/navigation/mergeNav';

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

/** Normalize a nav segment for permission keys (hyphen → underscore). */
export function tabPermSegment(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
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

/** True when the user has at least one Tab Settings grant for this app. */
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

export function isTabAvailable(
  permissions: ReadonlySet<string>,
  appName: string,
  tabSlug: string,
): boolean {
  // Global fail-open (no Tab Settings deployed yet).
  if (!userHasAnyTabGrant(permissions)) return true;
  // Per-app fail-open: configuring Sellium must not hide Arconte until
  // that app has its own tab.* grants.
  if (!userHasTabGrantForApp(permissions, appName)) return true;
  return (
    permissions.has(tabGrantKey(appName, tabSlug, 'available')) ||
    permissions.has(tabGrantKey(appName, tabSlug, 'visible'))
  );
}

export function isTabVisible(
  permissions: ReadonlySet<string>,
  appName: string,
  tabSlug: string,
): boolean {
  if (!userHasAnyTabGrant(permissions)) return true;
  if (!userHasTabGrantForApp(permissions, appName)) return true;
  return permissions.has(tabGrantKey(appName, tabSlug, 'visible'));
}

/**
 * Tabs whose slug or dynamic object key matches an object resource.
 * Returns at most one canonical tab so Object Settings never shows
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
