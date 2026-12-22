import { appGrantKey } from './appAccess';

/** «Apps» of the permission editor that are not in the navigation, and the grant that lets someone in. */
const OWN_ENTRANCE: Record<string, string> = {
  vantios: 'tool.vantios:execute',
  setup: 'setup:manage',
};

/**
 * The grant that opens an app. Without it the server lists neither the app nor its screens, whatever
 * else the person holds (`app_visible` in core-api/src/navigation.rs).
 */
export const entranceKey = (app: string): string => OWN_ENTRANCE[app] ?? appGrantKey(app, 'visible');

/** The grant that closes it for good: it wins over the entrance. */
const closedKey = (app: string): string | undefined => (OWN_ENTRANCE[app] ? undefined : appGrantKey(app, 'hidden'));

export const entranceKeys = (app: string): string[] => [entranceKey(app), ...(closedKey(app) ? [closedKey(app)!] : [])];

export function isEntered(grants: Iterable<string>, app: string): boolean {
  const held = new Set(grants);
  const closed = closedKey(app);
  return held.has(entranceKey(app)) && !(closed && held.has(closed));
}

export function setEntered(grants: ReadonlyArray<string>, app: string, on: boolean): string[] {
  if (!on) return grants.filter((g) => g !== entranceKey(app));
  return [...grants.filter((g) => g !== closedKey(app) && g !== entranceKey(app)), entranceKey(app)].sort();
}
