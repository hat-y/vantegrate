/**
 * Profile-level Vantegrate App access (separate from Configuración de pestañas).
 *
 * Keys are the Rust grant strings (core-types/src/grants.rs, ResourceType::App):
 * `app.<appName>:visible` | `app.<appName>:hidden`.
 *
 * Default-deny, mirroring `app_visible` in core-api/src/navigation.rs: an app is
 * accessible only with `:visible` and without `:hidden` (hidden wins). No grants,
 * or grants for other apps only → no access. The module licence (T35) is checked
 * by the backend, not here.
 */

import { tabPermSegment } from '@/core/setup/permissions/tabCatalog';

export type AppAccessAction = 'visible' | 'hidden';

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
    (key.endsWith(':visible') || key.endsWith(':hidden'))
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

export function isAppVisible(
  permissions: ReadonlySet<string> | ReadonlyArray<string>,
  appName: string,
): boolean {
  const list =
    permissions instanceof Set ? permissions : new Set(permissions);
  if (isAppHidden(list, appName)) return false;
  return list.has(appGrantKey(appName, 'visible'));
}

/** Launcher, page and BFF guards: accessible only when visible and not hidden (default-deny). */
export function effectiveAppAccess(
  grantKeys: ReadonlySet<string> | ReadonlyArray<string>,
  appName: string,
): boolean {
  return isAppVisible(grantKeys, appName);
}

export function appKeysForApps(appNames: ReadonlyArray<string>): Set<string> {
  const keys = new Set<string>();
  for (const name of appNames) {
    keys.add(appGrantKey(name, 'visible'));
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
        appGrantKey(row.appName, row.access ? 'visible' : 'hidden'),
      ),
    ),
  ].sort();
}
