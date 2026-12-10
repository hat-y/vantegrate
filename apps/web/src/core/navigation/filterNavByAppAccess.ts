import type { NavApp } from '@/core/navigation/types';
import { effectiveAppAccess } from '@/core/setup/permissions/appAccess';

/**
 * Filter NavApps by app access (`app.<name>:visible|hidden`, Rust grant strings).
 *
 * Default-deny, same rule as Rust `app_visible`: an app stays only with `:visible` and
 * without `:hidden`. An empty set, or one without `app.*` grants, yields no apps.
 */
export function filterNavByAppAccess(
  apps: ReadonlyArray<NavApp>,
  permissions: ReadonlySet<string> | ReadonlyArray<string>,
): NavApp[] {
  const set =
    permissions instanceof Set ? permissions : new Set(permissions);
  return apps
    .filter((app) => effectiveAppAccess(set, app.NAME))
    .map((app) => ({ ...app, tabs: app.tabs.map((t) => ({ ...t })) }));
}
