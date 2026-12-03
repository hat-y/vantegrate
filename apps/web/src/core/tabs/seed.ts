import type { TabsConfig, Tab } from './types';
import { resolveCoreNavigation } from '../navigation';

/**
 * Pinned Dashboard tab that every shell deployment seeds on first load.
 * Mirrored from the pre-PR1 `src/custom/tabs-config.ts` snapshot.
 */
const dashboardPinned: Tab = {
  id: 'pinned-dashboard',
  kind: 'route-fixed',
  appName: 'core',
  tabSlug: 'dashboard',
  componentKey: 'DashboardPage',
  label: 'Dashboard',
  pinned: true,
  openedAt: 0,
  lastAccessedAt: 0,
  membershipVersion: { counter: 1, actorId: 'dashboard-seed' },
};

/**
 * Canonical shell defaults for the tabs config. Clients compose
 * their `TabsConfig` from these defaults via the spread pattern:
 *
 *   export const TABS_CONFIG: TabsConfig = {
 *     ...TABS_CONFIG_DEFAULTS,
 *     ...clientOverrides,
 *   };
 *
 * All fields are fork-invariant (no client-specific values).
 */
export const TABS_CONFIG_DEFAULTS: TabsConfig = {
  pinnedSeed: [dashboardPinned],
  cap: { max: 25, exemptPinned: true },
  recentLimit: 5,
  overflowTriggerTabs: 7,
  storageKey: 'vantegrate:tabs:v2',
  broadcastChannel: 'vantegrate:tabs:v2',
  catalog: (profile) => ({ apps: resolveCoreNavigation(profile) }),
  routeFixed: [dashboardPinned],
};
