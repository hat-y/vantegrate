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

export { filterNavByAppAccess } from './filterNavByAppAccess';
export { filterNavByTabSettings } from './filterNavByTabSettings';
export type { TabNavFilterMode } from './filterNavByTabSettings';

export {
  filterNavByRequiredPermission,
  tabAllowedByRequiredPermission,
} from './filterNavByRequiredPermission';

export type { NavApp, NavTab, NavProfile } from './types';

export { getTabSlug } from './types';
