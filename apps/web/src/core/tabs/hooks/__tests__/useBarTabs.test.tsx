// @vitest-environment jsdom
/** The console is one screen that Sellium and Arconte list (AGENTS.md lesson 10): one tab. */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

let pathname = '/sellium/chat-console';
const push = vi.fn();
vi.mock('next/navigation', () => ({ usePathname: () => pathname, useRouter: () => ({ push }) }));

import { TabsProvider } from '../../TabsProvider';
import { useTabs } from '../../useTabs';
import { TABS_CONFIG_DEFAULTS } from '../../seed';
import { useBarTabs } from '../useBarTabs';

const tab = (appName: string, tabSlug: string, label: string) => ({
  kind: 'route-resolved' as const,
  appName,
  tabSlug,
  componentKey: `${appName}-${tabSlug}`,
  label,
  pinned: false,
  openedFrom: 'launcher' as const,
});

function show() {
  return renderHook(() => ({ bar: useBarTabs(), tabs: useTabs() }), {
    wrapper: ({ children }) => (
      <TabsProvider config={{ ...TABS_CONFIG_DEFAULTS, storageKey: 'bar-test' }}>{children}</TabsProvider>
    ),
  });
}
let clock = 1000;
const open = (result: ReturnType<typeof show>['result'], appName: string, slug: string, label: string) => {
  vi.setSystemTime((clock += 1000));
  act(() => result.current.tabs.openTabOrFocus(tab(appName, slug, label)));
};

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  push.mockClear();
  pathname = '/sellium/chat-console';
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('one section, one tab', () => {
  it('shows one «Consola», the one of the app used last', () => {
    const { result } = show();
    open(result, 'sellium', 'chat-console', 'Consola');
    open(result, 'sellium', 'products', 'Productos');
    pathname = '/arconte/consola';
    open(result, 'arconte', 'consola', 'Consola');
    expect(result.current.bar.items.map((i) => [i.label, i.href, i.active])).toEqual([
      ['Consola', '/arconte/consola', true],
      ['Productos', '/sellium/products', false],
    ]);
    // The bar orders by when a tab was opened: the screen keeps the time of its first door.
    const [consola, productos] = result.current.bar.items;
    expect(consola!.openedAt).toBeLessThan(productos!.openedAt);
    pathname = '/sellium/chat-console';
    open(result, 'sellium', 'chat-console', 'Consola');
    expect(result.current.bar.items.map((i) => i.href)).toEqual(['/sellium/chat-console', '/sellium/products']);
  });

  it('keeps the place of the tab and goes back to where the person was', () => {
    const { result } = show();
    open(result, 'arconte', 'consola', 'Consola');
    open(result, 'sellium', 'chat-console', 'Consola');
    pathname = '/sellium/products';
    open(result, 'sellium', 'products', 'Productos');
    expect(result.current.bar.items.map((i) => i.href)).toEqual(['/sellium/chat-console', '/sellium/products']);
  });

  it('closing it closes the console, not only one of its two doors', () => {
    const { result } = show();
    open(result, 'sellium', 'chat-console', 'Consola');
    open(result, 'arconte', 'consola', 'Consola');
    pathname = '/arconte/consola';
    open(result, 'sellium', 'products', 'Productos');
    act(() => result.current.bar.close(result.current.bar.items[0]!.id));
    expect(result.current.bar.items.map((i) => i.label)).toEqual(['Productos']);
    expect(result.current.tabs.state.tabs).toHaveLength(1);
  });

  it('two screens that only share a name stay apart', () => {
    const { result } = show();
    open(result, 'sellium', 'panel', 'Panel');
    open(result, 'arconte', 'estadisticas', 'Panel');
    expect(result.current.bar.items).toHaveLength(2);
  });
});
