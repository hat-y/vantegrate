/**
 * The screens an app lists in its menu (S17): a tab with `DEFAULT_ON === false` is out of the
 * menu but still reachable (search, links, URL). No `DEFAULT_ON` at all keeps it listed.
 */
export function menuTabs<T extends { DEFAULT_ON?: boolean }>(app: { tabs: readonly T[] }): T[] {
  return app.tabs.filter((tab) => tab.DEFAULT_ON !== false);
}
