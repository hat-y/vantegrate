import React from 'react';
import DashboardPage from '../pages/DashboardPage';
import { ComponentRegistry } from './types';

// Core registered pages.
//
// `UsersPage` is intentionally NOT registered here as of `remove-oracle-stub`:
// the local `/api/users` route it called was retired, and the planned
// rewire to a backend BFF is tracked as the follow-up
// `admin-users-rewire-to-backend`. Until that follow-up lands, the
// direct route `src/app/(app)/admin/users/page.tsx` renders a non-failing
// stub, and any dynamic-tab lookup for `COMPONENT_KEY=UsersPage` falls
// through to <TabPlaceholder>. The file `src/core/pages/UsersPage.tsx`
// remains on disk as the source-of-truth that the follow-up will reuse.
//
// `AccountsPage` was moved to `src/custom/pages/accounts/` as of
// `core-custom-boundary` PR8 (REQ-CCB-008). It is now registered via
// `customRegistry`.
export const coreRegistry: ComponentRegistry = {
  DashboardPage,
};

/**
 * Composes a merged registry from `coreRegistry` and the caller-supplied
 * `extra` registry. The extra entries take priority (last-write-wins)
 * so clients can override shell defaults by componentKey.
 *
 * This is the only seam from core into custom: core exports the builder,
 * the custom side calls it with its own registry. No `core/` file imports
 * from `@/custom/` at compile time.
 */
export function createMergedRegistry(extra: ComponentRegistry): ComponentRegistry {
  return { ...coreRegistry, ...extra };
}

/**
 * Resolves a component from the given registry by its key.
 */
export function getRegisteredComponent(
  registry: ComponentRegistry,
  key: string,
): React.ComponentType<Record<string, unknown>> | null {
  const Component = registry[key];
  if (!Component) return null;
  // Cast: registry components accept arbitrary props from their registered
  // page shape; callers pass through `Record<string, unknown>` via createElement.
  return Component as unknown as React.ComponentType<Record<string, unknown>>;
}
