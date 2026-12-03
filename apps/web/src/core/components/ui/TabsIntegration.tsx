'use client';

import React, { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { TabsProvider, useTabs } from '@/core/tabs/TabsProvider';
import { TABS_CONFIG } from '@/core/tabs-config';
import { findTabInNav } from '@/core/navigation';
import { customNavigation } from '@/custom/navigation/customNavigation';
import { ReopenShortcut } from '@/core/components/tabs/ReopenShortcut';
import { CapFullModalMount } from '@/core/components/tabs/CapFullModalMount';

// Listens to pathname changes and adds each visited URL to the tab store.
// Mirrors Salesforce-style behavior: visiting a tab keeps it open across
// future navigations, until the user closes it explicitly (or the cap hits).
function TabsAutoTrack(): null {
  const pathname = usePathname();
  const { openTabOrFocus } = useTabs();

  // Track the last pathname we already processed. We must NOT depend
  // on state.tabs because closing a tab mutates state.tabs and would
  // re-fire the effect, silently reopening the tab the user just
  // closed (the Chat Console lifecycle bug). The ref guards against
  // re-processing the same pathname and survives state churn.
  const lastHandledPathRef = useRef<string | null>(null);

  useEffect(() => {
    if (!pathname) return;
    if (pathname === lastHandledPathRef.current) return;

    if (pathname === '/' || pathname === '/dashboard') {
      lastHandledPathRef.current = pathname;
      return;
    }

    const pathParts = pathname.split('/').filter(Boolean);
    const appName = pathParts[0];
    const tabKey = pathParts[1];
    if (!appName) {
      lastHandledPathRef.current = pathname;
      return;
    }

    const nav = customNavigation();
    const { hasAccess, tab } = findTabInNav(nav, appName, tabKey ?? '');
    if (!hasAccess || !tab) {
      lastHandledPathRef.current = pathname;
      return;
    }

    // Schedule the actual open in a microtask so it runs AFTER
    // TabsProvider's hydration/SEED effect (the provider's hydration
    // effect is parent-level and commits last). Without this defer,
    // the OPEN dispatched here would be overwritten by the SEED that
    // runs immediately after, silently dropping the chat-console tab
    // on first paint. openTabOrFocus internally dedupes via sameRoute
    // against the latest state via stateRef, so the closure `state`
    // is intentionally not read here.
    queueMicrotask(() => {
      openTabOrFocus({
        kind: 'route-resolved',
        appName: appName.toLowerCase(),
        tabSlug: tab.SLUG,
        componentKey: tab.COMPONENT_KEY,
        label: tab.LABEL,
        pinned: false,
      });
    });

    lastHandledPathRef.current = pathname;
  }, [pathname, openTabOrFocus]);

  return null;
}

export interface TabsIntegrationProps {
  children: React.ReactNode;
}

export function TabsIntegration({ children }: TabsIntegrationProps) {
  return (
    <TabsProvider config={TABS_CONFIG}>
      <TabsAutoTrack />
      {children}
      <ReopenShortcut />
      <CapFullModalMount />
    </TabsProvider>
  );
}
