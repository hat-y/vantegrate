/**
 * resolveDynamicTab.tsx — dispatches dynamic tab-dynamic-* IDs to EntityScreen
 * via the existing bindEntityScreen closure factory from registry.custom.
 *
 * Server Component — no client state needed.  Bypasses the registry because
 * the single EntityScreen binding does not have a stable COMPONENT_KEY string
 * (REQ-DYN-005, REQ-DYN-006).
 */

import React from 'react';
import type { NavTab } from '@/core/navigation/types';
import { bindEntityScreen } from '@/core/registry/registry.custom';

export interface ResolveDynamicTabArgs {
  appName: string;
  tabKey: string;
  tab: NavTab;
  /** The query of the page: the list filters, orders and pages by it. */
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Extract objectKey from a dynamic NavTab ID and render EntityScreen.
 *
 * Pure w.r.t. inputs — unit-testable in isolation.
 */
export function resolveDynamicTab(
  args: ResolveDynamicTabArgs,
): React.ReactElement {
  const objectKey = args.tab.ID.replace(/^tab-dynamic-/, '');
  const Screen = bindEntityScreen(objectKey, args.tabKey);
  return React.createElement(Screen, { searchParams: args.searchParams });
}
