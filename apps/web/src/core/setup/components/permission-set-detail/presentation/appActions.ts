import { appActionsOf, type AppActionDef } from '../../../permissions/featureCatalog';
import { norm } from '../model';

/** What an app-level action still needs before it can be turned on (labels of the missing ones). */
export function missingForAction(grants: ReadonlyArray<string>, action: AppActionDef): string[] {
  const held = new Set(grants);
  return action.dependsOn
    .filter((k) => !held.has(k))
    .map((k) => appActionsOf(action.appName).find((o) => o.key === k)?.label ?? k);
}

/**
 * Turns one app-level action on or off. Turning on writes only that grant (the screen blocks it
 * until what it needs is on). Turning off also clears what depended on it; `removed` names those
 * labels so the screen can say so. Never touches a grant outside the app's own actions.
 */
export function applyAppAction(
  grants: ReadonlyArray<string>,
  action: AppActionDef,
  on: boolean,
): { grants: string[]; removed: string[] } {
  if (on) return { grants: norm([...grants, action.key]), removed: [] };
  const siblings = appActionsOf(action.appName);
  const gone = new Set([action.key]);
  const removed: string[] = [];
  const held = new Set(grants);
  for (let grew = true; grew; ) {
    grew = false;
    for (const other of siblings) {
      if (!gone.has(other.key) && other.dependsOn.some((d) => gone.has(d))) {
        gone.add(other.key);
        if (held.has(other.key)) removed.push(other.label);
        grew = true;
      }
    }
  }
  return { grants: norm(grants.filter((k) => !gone.has(k))), removed };
}
