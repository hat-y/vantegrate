/**
 * Barrel export for `src/core/navigation`.
 *
 * Consumers can import any public symbol from `@/core/navigation`
 * without caring which file it lives in.
 */

export { createNavApp } from './createNavApp';
export type { CreateNavAppInput, CreateNavTabInput } from './createNavApp';

export {
  resolveCoreNavigation,
  findTabInNav,
} from './resolveNavigation';

export { navigationToNavApps, parseNavigationDto } from './fromBackend';

export {
  NAVIGATION_ERROR_MESSAGE,
  ensureNavigationLoaded,
  getNavigationSnapshot,
  getServerNavigationSnapshot,
  refreshNavigation,
  resetNavigationStore,
  seedNavigationForTests,
  subscribeNavigation,
} from './navigationStore';
export type { NavigationSnapshot, NavigationStatus } from './navigationStore';

export { filterNavByAppAccess } from './filterNavByAppAccess';
export { filterNavByTabSettings } from './filterNavByTabSettings';
export type { TabNavFilterMode } from './filterNavByTabSettings';

export {
  filterNavByRequiredPermission,
  tabAllowedByRequiredPermission,
} from './filterNavByRequiredPermission';

export type { NavApp, NavTab, NavProfile } from './types';

export { getTabSlug } from './types';
