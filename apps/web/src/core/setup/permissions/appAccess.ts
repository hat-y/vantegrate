/**
 * Profile-level Vantegrate App access (separate from Tab Settings).
 *
 * Keys: `app.<appName>:available` | `app.<appName>:hidden`
 *
 * Fail-open: no `app.*` grants → every app stays visible.
 * Hidden wins over available.
 * Per-app fail-open: other apps are configured, this app has neither key → show.
 */

import { tabPermSegment } from '@/core/setup/permissions/tabCatalog';

export type AppAccessAction = 'available' | 'hidden';

export type AppAccessRow = {
  appName: string;
  access: boolean;
};

export function appGrantKey(
  appName: string,
  action: AppAccessAction,
): string {
  return `app.${tabPermSegment(appName)}:${action}`;
}

export function isAppAccessGrantKey(key: string): boolean {
  return (
    key.startsWith('app.') &&
    (key.endsWith(':available') || key.endsWith(':hidden'))
  );
}

export function userHasAnyAppGrant(
  permissions: ReadonlySet<string> | ReadonlyArray<string>,
): boolean {
  const list =
    permissions instanceof Set ? permissions : new Set(permissions);
  for (const key of list) {
    if (isAppAccessGrantKey(key)) return true;
  }
  return false;
}

export function isAppHidden(
  permissions: ReadonlySet<string> | ReadonlyArray<string>,
  appName: string,
): boolean {
  const list =
    permissions instanceof Set ? permissions : new Set(permissions);
  return list.has(appGrantKey(appName, 'hidden'));
}

export function isAppAvailable(
  permissions: ReadonlySet<string> | ReadonlyArray<string>,
  appName: string,
): boolean {
  const list =
    permissions instanceof Set ? permissions : new Set(permissions);
  if (isAppHidden(list, appName)) return false;
  return list.has(appGrantKey(appName, 'available'));
}

/** Profiles preview + launcher: show unless explicitly hidden. */
export function effectiveAppAccess(
  grantKeys: ReadonlySet<string> | ReadonlyArray<string>,
  appName: string,
): boolean {
  return !isAppHidden(grantKeys, appName);
}

export function appKeysForApps(appNames: ReadonlyArray<string>): Set<string> {
  const keys = new Set<string>();
  for (const name of appNames) {
    keys.add(appGrantKey(name, 'available'));
    keys.add(appGrantKey(name, 'hidden'));
  }
  return keys;
}

export function desiredAppGrantsFromAccess(
  rows: ReadonlyArray<AppAccessRow>,
): string[] {
  return [
    ...new Set(
      rows.map((row) =>
        appGrantKey(row.appName, row.access ? 'available' : 'hidden'),
      ),
    ),
  ].sort();
}
