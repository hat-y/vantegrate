'use client';

import { useCallback, useMemo } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useTabs } from '@/core/tabs/useTabs';
import { orderForBar } from '@/core/tabs/orderForBar';
import { useActiveApp, useNavigationApps } from '@/core/tabs/activeApp';
import { buildTabHref, isSharedScreen, screenKey } from '@/core/tabs/tabHref';
import type { Tab } from '@/core/tabs/types';

/** The open tabs as the person sees them, and the rules for going to one and closing one. */
export function useBarTabs() {
  const pathname = usePathname();
  const router = useRouter();
  const { state, activateTab, closeTab } = useTabs();
  const apps = useNavigationApps();
  const activeApp = useActiveApp()?.NAME.toLowerCase();

  const items = useMemo(() => {
    const { pinned, normal } = orderForBar(state.tabs);
    // In the order of the bar, so a screen keeps the place of its first tab.
    const screens = new Map<string, Tab[]>();
    for (const t of [...pinned, ...normal]) {
      const screen = screenKey(t.appName, t.tabSlug);
      screens.set(screen, [...(screens.get(screen) ?? []), t]);
    }
    return [...screens.values()].map((doors) => {
      // A pinned one stands for the screen; else the one used last.
      const t = doors.find((d) => d.pinned) ?? doors.reduce((a, b) => (b.lastAccessedAt > a.lastAccessedAt ? b : a));
      const here = doors.find((d) => buildTabHref(d.appName, d.tabSlug) === pathname);
      const shown = here ?? t;
      const app = apps.find((a) => a.NAME.toLowerCase() === shown.appName.toLowerCase());
      // Said only when going there changes the app.
      const elsewhere =
        app && activeApp !== undefined && app.NAME.toLowerCase() !== activeApp && !isSharedScreen(shown.appName, shown.tabSlug);
      return {
        id: t.id,
        appName: shown.appName,
        tabSlug: shown.tabSlug,
        componentKey: shown.componentKey,
        label: t.label,
        pinned: t.pinned,
        closeable: !t.pinned,
        // The place in the bar is of the first door opened, so the tab does not jump.
        openedAt: doors[0]!.openedAt,
        pinnedAt: t.pinnedAt,
        openedFrom: t.openedFrom,
        href: buildTabHref(shown.appName, shown.tabSlug),
        active: Boolean(here),
        otherApp: elsewhere ? { label: app.LABEL, icon: app.ICON } : undefined,
      };
    });
  }, [pathname, state.tabs, apps, activeApp]);

  const activate = useCallback(
    (id: string): void => {
      if (state.tabs.some((t) => t.id === id)) activateTab(id);
    },
    [state.tabs, activateTab],
  );

  // Closing the tab on screen goes to the next one, else the previous one, else the landing.
  const close = useCallback(
    (id: string): void => {
      const index = items.findIndex((t) => t.id === id);
      const item = items[index];
      if (item && !item.closeable) return;
      // Every door of the screen: closing one would show the tab of the other.
      const target = state.tabs.find((t) => t.id === id);
      const screen = target && screenKey(target.appName, target.tabSlug);
      for (const t of state.tabs) {
        if (screenKey(t.appName, t.tabSlug) === screen) closeTab(t.id);
      }
      if (!item?.active) return;
      const remaining = items.filter((t) => t.id !== id);
      router.push((remaining[index] ?? remaining[index - 1])?.href ?? '/inicio');
    },
    [items, state.tabs, closeTab, router],
  );

  return { items, activate, close };
}
