'use client';

import React, { useMemo, useState } from 'react';
import { useTabs } from '@/core/tabs/useTabs';
import { TABS_CONFIG } from '@/core/tabs-config';
import type { Tab, NavApp } from '@/core/tabs/types';

export interface LauncherRenderProps {
  apps: NavApp[];
  recents: Tab[];
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onPickApp: (app: NavApp) => void;
  onPickRecent: (tab: Tab) => void;
  onClose: () => void;
}

export interface VantegrateCatalogAdapterProps {
  tabs: Tab[];
  renderLauncher: (props: LauncherRenderProps) => React.ReactNode;
}

export function VantegrateCatalogAdapter(props: VantegrateCatalogAdapterProps) {
  const { tabs, renderLauncher } = props;
  const [searchQuery, setSearchQuery] = useState('');
  const { openTabOrFocus, activateTab } = useTabs();

  const apps = useMemo<NavApp[]>(
    () => TABS_CONFIG.catalog('admin').apps,
    [],
  );

  const recents = useMemo<Tab[]>(() => {
    const seen = new Set<string>();
    const result: Tab[] = [];
    const sorted = [...tabs].sort(
      (a, b) => b.lastAccessedAt - a.lastAccessedAt,
    );
    for (const t of sorted) {
      const key = `${t.kind}|${t.appName}|${t.tabSlug}|${t.componentKey}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(t);
      if (result.length >= TABS_CONFIG.recentLimit) break;
    }
    return result;
  }, [tabs]);

  const onPickApp = (app: NavApp): void => {
    const firstTab = app.tabs[0];
    if (!firstTab) return;
    openTabOrFocus({
      kind: 'route-resolved',
      appName: app.NAME.toLowerCase(),
      tabSlug: firstTab.SLUG,
      componentKey: firstTab.COMPONENT_KEY,
      label: firstTab.LABEL,
      pinned: false,
    });
  };

  const onPickRecent = (tab: Tab): void => {
    activateTab(tab.id);
  };

  return (
    <>
      {renderLauncher({
        apps,
        recents,
        searchQuery,
        onSearchChange: setSearchQuery,
        onPickApp,
        onPickRecent,
        onClose: () => setSearchQuery(''),
      })}
    </>
  );
}
