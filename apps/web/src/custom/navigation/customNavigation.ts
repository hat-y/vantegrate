import type { NavApp } from '@/core/navigation/types';
import { SELLIUM_NAV } from '@/core/navigation/sellium';
import { ARCONTE_NAV } from '@/core/navigation/arconte';

/**
 * Returns the full static NavApp list for this client.
 *
 * Core no longer owns any NavApp data. The client composes its apps
 * through the `createNavApp` builder and aggregates them here.
 */
export function customNavigation(): NavApp[] {
  return [SELLIUM_NAV, ARCONTE_NAV];
}
