import { appGrantKey } from './appAccess';

/** «Apps» of the permission editor that are not in the navigation, and the grant that lets someone in. */
const OWN_ENTRANCE: Record<string, string> = {
  vantios: 'tool.vantios:execute',
  setup: 'setup:manage',
};

/** Model, conversation and consumption pages ask for the VantiOS licence, not for opening VantiOS (vantios/admin.rs, conversations.rs). */
export const VANTIOS_PAGE_GRANTS: ReadonlySet<string> = new Set([
  'tool.vantios-models:execute',
  'tool.vantios-conversations:execute',
  'tool.vantios-usage:execute',
]);

/**
 * Grants of a page under Configuración. The server asks them for no app; the web reaches the page only
 * with `setup:manage` (app/(app)/setup/layout.tsx).
 */
export const CONFIG_PAGE_GRANTS: ReadonlySet<string> = new Set([
  ...VANTIOS_PAGE_GRANTS,
  'tool.external-credentials:execute',
  'tool.email-mailbox:execute',
  'tool.login-as:execute',
  'tool.user-photos:execute',
  'tool.agent-lab:execute',
  'tool.agent-lab-run:execute',
  'tool.agent-lab-settings:execute',
  'tool.agent-lab-publish:execute',
]);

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
