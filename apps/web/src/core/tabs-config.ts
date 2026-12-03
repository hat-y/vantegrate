'use client';

import type { TabsConfig } from '@/core/tabs/types';
import { TABS_CONFIG_DEFAULTS } from '@/core/tabs/seed';
import { customNavigation } from '@/custom/navigation/customNavigation';

/**
 * Client overrides for the TabsConfig. Spreads on top of the core
 * defaults (`TABS_CONFIG_DEFAULTS` from `@/core/tabs/seed`).
 *
 * The catalog override injects the client's NavApp list (built via
 * `createNavApp`) because core no longer owns any NavApp data
 * (REQ-CCB-002).
 */
const clientOverrides: Partial<TabsConfig> = {
  catalog: () => ({ apps: customNavigation() }),
};

export const TABS_CONFIG: TabsConfig = {
  ...TABS_CONFIG_DEFAULTS,
  ...clientOverrides,
};
