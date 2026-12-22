'use client';

import { useCallback, useMemo } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useTabs } from '@/core/tabs/useTabs';
import { orderForBar } from '@/core/tabs/orderForBar';
import { buildTabHref } from '@/core/tabs/tabHref';

/** The open tabs as the person sees them, and the rules for going to one and closing one. */
export function useBarTabs() {
  const pathname = usePathname();
  const router = useRouter();
  const { state, activateTab, closeTab } = useTabs();

  const items = useMemo(() => {
    const { pinned, normal } = orderForBar(state.tabs);
    const seen = new Set<string>();
    return [...pinned, ...normal].flatMap((t) => {
      const route = `${t.appName}|${t.tabSlug}`.toLowerCase();
      if (seen.has(route)) return [];
      seen.add(route);
      const href = buildTabHref(t.appName, t.tabSlug);
      return [
        {
          id: t.id,
          appName: t.appName,
          tabSlug: t.tabSlug,
          componentKey: t.componentKey,
          label: t.label,
          pinned: t.pinned,
          closeable: !t.pinned,
          openedAt: t.openedAt,
          pinnedAt: t.pinnedAt,
          openedFrom: t.openedFrom,
          href,
          active: pathname === href,
        },
      ];
    });
  }, [pathname, state.tabs]);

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
      closeTab(id);
      if (!item?.active) return;
      const remaining = items.filter((t) => t.id !== id);
      router.push((remaining[index] ?? remaining[index - 1])?.href ?? '/inicio');
    },
    [items, closeTab, router],
  );

  return { items, activate, close };
}
