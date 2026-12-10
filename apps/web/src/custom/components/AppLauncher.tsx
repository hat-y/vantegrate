'use client';

import React from 'react';
import { AppLauncher as CoreAppLauncher } from '@/core/components/AppLauncher';
import { TABS_CONFIG } from '@/core/tabs-config';
import { useLauncherNavigation } from '@/custom/components/navigation/useLauncherNavigation';

/**
 * Client App Launcher: apps and tabs come only from `GET /api/navigation` (Rust, default-deny).
 * Loading or error → no apps (fail-closed); on error a Spanish message is shown.
 */
export function AppLauncher({ className }: { className?: string }) {
  const { apps, error } = useLauncherNavigation();

  return (
    <CoreAppLauncher
      className={className}
      tabsConfig={TABS_CONFIG}
      appsOverride={apps}
      errorMessage={error?.message ?? null}
    />
  );
}
