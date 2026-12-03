import type { Tab } from './types';

export interface OrderForBarResult {
  pinned: Tab[];
  normal: Tab[];
}

/**
 * Partitions tabs into a pinned block and a normal block, each sorted by
 * (openedAt ASC, id ASC).  The caller can flatten: [...pinned, ...normal].
 *
 * WorkspaceTabBar and AppShell both use this so the bar order is consistent.
 */
export function orderForBar(tabs: Tab[]): OrderForBarResult {
  // Pinned block: order by pinnedAt (pin time), falling back to openedAt
  // for legacy tabs that lack pinnedAt.
  const pinnedCmp = (a: Tab, b: Tab): number =>
    (a.pinnedAt ?? a.openedAt) - (b.pinnedAt ?? b.openedAt) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

  // Normal block: stable by openedAt ASC, id ASC.
  const normalCmp = (a: Tab, b: Tab): number =>
    a.openedAt - b.openedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

  const pinned = tabs.filter((t) => t.pinned).slice().sort(pinnedCmp);
  const normal = tabs.filter((t) => !t.pinned).slice().sort(normalCmp);
  return { pinned, normal };
}
