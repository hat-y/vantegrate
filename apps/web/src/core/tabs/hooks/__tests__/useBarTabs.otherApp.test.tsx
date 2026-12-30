// @vitest-environment jsdom
/** A tab of another app says which, before the person clicks (bravik-context-and-counts S7). */
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

let pathname = '/sellium/products';
vi.mock('next/navigation', () => ({ usePathname: () => pathname, useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ children, prefetch: _p, ...props }: React.ComponentProps<'a'> & { prefetch?: boolean }) => <a {...props}>{children}</a>,
}));
vi.mock('@/core/navigation/navigationStore', () => {
  const app = (NAME: string, LABEL: string, slugs: string[]) => ({
    NAME, LABEL, ICON: null, tabs: slugs.map((SLUG) => ({ SLUG, LABEL: SLUG, COMPONENT_KEY: SLUG })),
  });
  const snapshot = {
    apps: [
      app('sellium', 'Sellium', ['products', 'chat-console']),
      app('arconte', 'Arconte', ['estadisticas', 'consola']),
    ],
  };
  return { subscribeNavigation: () => () => {}, getNavigationSnapshot: () => snapshot, getServerNavigationSnapshot: () => snapshot };
});

import { TabsProvider } from '../../TabsProvider';
import { useTabs } from '../../useTabs';
import { TABS_CONFIG_DEFAULTS } from '../../seed';
import { WorkspaceTabBar } from '../../components/WorkspaceTabBar';
import { useBarTabs } from '../useBarTabs';

const store = vi.hoisted(() => ({ open: (() => {}) as (tab: unknown) => void }));
function Bar() {
  const { openTabOrFocus } = useTabs();
  React.useEffect(() => {
    store.open = openTabOrFocus as (tab: unknown) => void;
  }, [openTabOrFocus]);
  const { items, activate, close } = useBarTabs();
  return <WorkspaceTabBar tabs={items} onActivate={activate} onClose={close} />;
}
let clock = 1000;
const go = (appName: string, tabSlug: string, label: string) => {
  vi.setSystemTime((clock += 1000));
  pathname = `/${appName}/${tabSlug}`;
  act(() => store.open({ kind: 'route-resolved', appName, tabSlug, componentKey: tabSlug, label, pinned: false, openedFrom: 'launcher' }));
};
const tabs = () => screen.getAllByRole('tab').map((t) => [t.getAttribute('aria-label'), t.getAttribute('title')]);

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('names the app of the tabs that are not of the one on screen, and never of the console', () => {
  render(
    <TabsProvider config={{ ...TABS_CONFIG_DEFAULTS, storageKey: 'bar-app-test' }}>
      <Bar />
    </TabsProvider>,
  );
  go('arconte', 'estadisticas', 'Estadísticas');
  go('arconte', 'consola', 'Consola');
  go('sellium', 'products', 'Productos');
  const inArconte = 'Estadísticas, en Arconte';
  expect(tabs()).toEqual([[inArconte, inArconte], ['Consola', 'Consola'], ['Productos', 'Productos']]);
  expect(screen.getAllByTestId('workspace-tab-other-app')).toHaveLength(1);

  go('arconte', 'estadisticas', 'Estadísticas');
  const inSellium = 'Productos, en Sellium';
  expect(tabs()).toEqual([['Estadísticas', 'Estadísticas'], ['Consola', 'Consola'], [inSellium, inSellium]]);
});
