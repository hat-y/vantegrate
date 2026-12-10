'use client';

import type { TabsConfig } from '@/core/tabs/types';
import { TABS_CONFIG_DEFAULTS } from '@/core/tabs/seed';
import { getNavigationSnapshot } from '@/core/navigation/navigationStore';

/**
 * Client TabsConfig. The catalog is the caller's navigation from `GET /api/navigation`
 * (shared store): empty while loading or on error (fail-closed), never a static list.
 * Core owns no NavApp data (REQ-CCB-002).
 */
const clientOverrides: Partial<TabsConfig> = {
  catalog: () => ({ apps: getNavigationSnapshot().apps }),
};

export const TABS_CONFIG: TabsConfig = {
  ...TABS_CONFIG_DEFAULTS,
  ...clientOverrides,
};
