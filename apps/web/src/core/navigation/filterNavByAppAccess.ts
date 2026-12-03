import type { NavApp } from '@/core/navigation/types';
import {
  effectiveAppAccess,
  userHasAnyAppGrant,
} from '@/core/setup/permissions/appAccess';

/**
 * Filter NavApps by Profile app access (`app.<name>:available|hidden`).
 *
 * Fail-open: if the user has no `app.*` grants, return apps unchanged
 * (pre-Profiles deployments and roles that never saved App access).
 * Hidden wins; an app with neither key stays visible (per-app fail-open).
 */
export function filterNavByAppAccess(
  apps: ReadonlyArray<NavApp>,
  permissions: ReadonlySet<string> | ReadonlyArray<string>,
): NavApp[] {
  const set =
    permissions instanceof Set ? permissions : new Set(permissions);
  const cloned = apps.map((app) => ({
    ...app,
    tabs: app.tabs.map((t) => ({ ...t })),
  }));
  if (!userHasAnyAppGrant(set)) return cloned;
  return cloned.filter((app) => effectiveAppAccess(set, app.NAME));
}
