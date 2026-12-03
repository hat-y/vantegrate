'use client';

import React from 'react';
import { AppLauncher as CoreAppLauncher } from '@/core/components/AppLauncher';
import { TABS_CONFIG } from '@/core/tabs-config';
import { useLauncherNavigation } from '@/custom/components/navigation/useLauncherNavigation';
import { useEffectivePermissions } from '@/core/auth/useEffectivePermissions';

/**
 * Client App Launcher: dynamic nav (custom objects) + Tab Settings filter.
 */
export function AppLauncher({ className }: { className?: string }) {
  const { apps } = useLauncherNavigation();
  const { permissions } = useEffectivePermissions();

  return (
    <CoreAppLauncher
      className={className}
      tabsConfig={TABS_CONFIG}
      appsOverride={apps}
      permissions={permissions}
    />
  );
}
