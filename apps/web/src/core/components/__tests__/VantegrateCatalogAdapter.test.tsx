// @vitest-environment jsdom
// Regression coverage for the bulk Sellium close bug:
// VantegrateCatalogAdapter.onCloseApp closes every non-pinned tab of
// the app but never navigates, so when the current URL belongs to one
// of the just-closed tabs it stays stranded on a route whose tab no
// longer exists. The fix must push to a safe fallback (next visible
// neighbor or /dashboard) without touching unrelated active routes.

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';

// ---------------------------------------------------------------
// Mock next/navigation with a controlled pathname + router
// ---------------------------------------------------------------
let mockPathname = '/';
const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockPrefetch = vi.fn();

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    prefetch: mockPrefetch,
  }),
}));

// ---------------------------------------------------------------
// Mock useTabs with a controlled state so we can drive closeAppTabs
// and observe router.push behavior
// ---------------------------------------------------------------
interface MockTab {
  id: string;
  kind: 'route-resolved' | 'route-fixed';
  appName: string;
  tabSlug: string;
  componentKey: string;
  label: string;
  pinned: boolean;
  openedAt: number;
  lastAccessedAt: number;
  membershipVersion: { counter: number; actorId: string };
}

let mockTabsState: { tabs: MockTab[] };

const mockOpenTabOrFocus = vi.fn();
const mockOpenAppTabs = vi.fn();
const mockCloseTab = vi.fn();
const mockCloseAppTabs = vi.fn((appName: string): number => {
  const before = mockTabsState.tabs.length;
  mockTabsState = {
    tabs: mockTabsState.tabs.filter(
      (t) => !(t.appName === appName && !t.pinned),
    ),
  };
  return before - mockTabsState.tabs.length;
});
const mockPinTab = vi.fn();
const mockUnpinTab = vi.fn();
const mockMoveTab = vi.fn();
const mockActivateTab = vi.fn();
const mockReopenLastClosed = vi.fn();
const mockClear = vi.fn();
const mockHydrate = vi.fn();
const mockDispatch = vi.fn();

vi.mock('@/core/tabs/useTabs', () => ({
  useTabs: () => ({
    state: mockTabsState,
    openTabOrFocus: mockOpenTabOrFocus,
    openAppTabs: mockOpenAppTabs,
    closeTab: mockCloseTab,
    closeAppTabs: mockCloseAppTabs,
    pinTab: mockPinTab,
    unpinTab: mockUnpinTab,
    moveTab: mockMoveTab,
    activateTab: mockActivateTab,
    reopenLastClosed: mockReopenLastClosed,
    clear: mockClear,
    hydrate: mockHydrate,
    dispatch: mockDispatch,
  }),
}));

// ---------------------------------------------------------------
// Import the production adapter after mocks are installed
// ---------------------------------------------------------------
import {
  VantegrateCatalogAdapter,
  pickCloseFallbackHref,
  buildTabHref,
} from '@/core/tabs/VantegrateCatalogAdapter';
import type { NavApp, NavTab, Tab, TabsConfig } from '@/core/tabs/types';

// Minimal TabsConfig mock for the adapter test harness.
// The tests only exercise onCloseApp (tab lifecycle), not catalog resolution,
// so a stub catalog returning 0 apps is sufficient.
const mockTabsConfig: TabsConfig = {
  pinnedSeed: [],
  cap: { max: 25, exemptPinned: true },
  recentLimit: 5,
  overflowTriggerTabs: 7,
  storageKey: 'test:tabs:v2',
  broadcastChannel: 'test-tabs',
  catalog: () => ({ apps: [] }),
  routeFixed: [],
};

function makeSelliumNav(): NavApp {
  return {
    ID: 'app-sellium',
    NAME: 'sellium',
    LABEL: 'Sellium',
    ICON: 'chat_bubble',
    SORT_ORDER: 1,
    tabs: [
      {
        ID: 'tab-sellium-chat-console',
        APP_ID: 'app-sellium',
        LABEL: 'Chat Console',
        COMPONENT_KEY: 'SelliumChatConsolePage',
        SORT_ORDER: 1,
        SLUG: 'chat-console',
      },
      {
        ID: 'tab-sellium-comparator',
        APP_ID: 'app-sellium',
        LABEL: 'A/B Benchmark',
        COMPONENT_KEY: 'ComparatorPage',
        SORT_ORDER: 2,
        SLUG: 'comparator',
      },
      {
        ID: 'tab-sellium-orders',
        APP_ID: 'app-sellium',
        LABEL: 'Pedidos',
        COMPONENT_KEY: 'OrderPage',
        SORT_ORDER: 5,
        SLUG: 'orders',
      },
    ] as NavTab[],
  };
}

function makeTab(partial: Partial<MockTab>): MockTab {
  return {
    id: 'tab-default',
    kind: 'route-resolved',
    appName: 'sellium',
    tabSlug: 'chat-console',
    componentKey: 'SelliumChatConsolePage',
    label: 'Chat Console',
    pinned: false,
    openedAt: 100,
    lastAccessedAt: 100,
    membershipVersion: { counter: 1, actorId: 'test' },
    ...partial,
  };
}

function makeRealTab(partial: Partial<Tab>): Tab {
  return {
    id: 'tab-default',
    kind: 'route-resolved',
    appName: 'sellium',
    tabSlug: 'chat-console',
    componentKey: 'SelliumChatConsolePage',
    label: 'Chat Console',
    pinned: false,
    openedAt: 100,
    lastAccessedAt: 100,
    membershipVersion: { counter: 1, actorId: 'test' },
    ...partial,
  };
}

beforeEach(() => {
  mockPathname = '/';
  mockTabsState = { tabs: [] };
  mockPush.mockClear();
  mockReplace.mockClear();
  mockPrefetch.mockClear();
  mockOpenTabOrFocus.mockClear();
  mockOpenAppTabs.mockClear();
  mockCloseTab.mockClear();
  mockPinTab.mockClear();
  mockUnpinTab.mockClear();
  mockMoveTab.mockClear();
  mockActivateTab.mockClear();
  mockReopenLastClosed.mockClear();
  mockClear.mockClear();
  mockHydrate.mockClear();
  mockDispatch.mockClear();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('VantegrateCatalogAdapter.onCloseApp route-awareness', () => {
  it('closing all Sellium tabs while on a Sellium route navigates to /dashboard', () => {
    mockPathname = '/sellium/chat-console';
    mockTabsState = {
      tabs: [
        makeTab({ id: 'tab-chat', tabSlug: 'chat-console' }),
        makeTab({ id: 'tab-comp', tabSlug: 'comparator' }),
      ],
    };

    const apps: NavApp[] = [makeSelliumNav()];
    let capturedOnCloseApp: ((app: NavApp) => void) | null = null;

    render(
      React.createElement(VantegrateCatalogAdapter, {
        config: mockTabsConfig,
        renderLauncher: (props) => {
          capturedOnCloseApp = props.onCloseApp;
          return React.createElement('div', null, 'launcher');
        },
      }),
    );

    expect(capturedOnCloseApp).not.toBeNull();
    capturedOnCloseApp!(apps[0]);

    // RED: today no navigation happens. The fix must push to /dashboard
    // when there are no remaining tabs of any app.
    expect(mockPush).toHaveBeenCalledWith('/dashboard');
  });

  it('TRIANGULATE: closing Sellium tabs while on an unrelated route does NOT navigate', () => {
    mockPathname = '/dashboard'; // user is on the Dashboard, not Sellium
    mockTabsState = {
      tabs: [
        makeTab({ id: 'tab-chat', tabSlug: 'chat-console' }),
      ],
    };

    const apps: NavApp[] = [makeSelliumNav()];
    let capturedOnCloseApp: ((app: NavApp) => void) | null = null;

    render(
      React.createElement(VantegrateCatalogAdapter, {
        config: mockTabsConfig,
        renderLauncher: (props) => {
          capturedOnCloseApp = props.onCloseApp;
          return React.createElement('div', null, 'launcher');
        },
      }),
    );

    capturedOnCloseApp!(apps[0]);

    // Unrelated route — must NOT trigger a navigation.
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('TRIANGULATE: closing Sellium tabs while on Sellium and the pinned Dashboard is the only survivor → navigate to /dashboard exactly', () => {
    mockPathname = '/sellium/chat-console';
    mockTabsState = {
      tabs: [
        // dashboard is pinned (route-fixed), so it survives the close.
        // Production seed in src/custom/tabs-config.ts uses
        // appName='core' (not 'sellium'); mirror it here so the
        // canonical /dashboard route resolution is exercised end-to-end.
        makeTab({
          id: 'tab-dashboard',
          kind: 'route-fixed',
          appName: 'core',
          tabSlug: 'dashboard',
          componentKey: 'DashboardPage',
          label: 'Dashboard',
          pinned: true,
          openedAt: 0,
          lastAccessedAt: 0,
        }),
        makeTab({ id: 'tab-chat', tabSlug: 'chat-console' }),
      ],
    };

    const apps: NavApp[] = [makeSelliumNav()];
    let capturedOnCloseApp: ((app: NavApp) => void) | null = null;

    render(
      React.createElement(VantegrateCatalogAdapter, {
        config: mockTabsConfig,
        renderLauncher: (props) => {
          capturedOnCloseApp = props.onCloseApp;
          return React.createElement('div', null, 'launcher');
        },
      }),
    );

    capturedOnCloseApp!(apps[0]);

    // The dashboard pinned tab is the only survivor; its canonical
    // route is '/dashboard' (defined by app/(app)/dashboard/page.tsx).
    // The adapter MUST push exactly '/dashboard' — never
    // '/core/dashboard' (which 404s through the [appName]/[tabKey]
    // dynamic page) or any other variant.
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/dashboard');
  });
});

describe('pickCloseFallbackHref (central close-navigation policy)', () => {
  it('returns /dashboard when no tabs remain', () => {
    const closingHrefs = new Set<string>([
      buildTabHref('sellium', 'chat-console'),
    ]);
    const remaining: Tab[] = [];
    expect(pickCloseFallbackHref(closingHrefs, remaining)).toBe('/dashboard');
  });

  it('returns /dashboard when the pinned Dashboard is the only survivor (canonical route, not /core/dashboard)', () => {
    const closingHrefs = new Set<string>([
      buildTabHref('sellium', 'chat-console'),
    ]);
    const remaining: Tab[] = [
      makeRealTab({
        id: 'tab-dashboard',
        kind: 'route-fixed',
        appName: 'core',
        tabSlug: 'dashboard',
        componentKey: 'DashboardPage',
        label: 'Dashboard',
        pinned: true,
        openedAt: 0,
        lastAccessedAt: 0,
      }),
    ];
    // The dashboard pinned tab lives at appName='core', tabSlug=
    // 'dashboard', which buildTabHref would render as '/core/
    // dashboard'. The canonical route for the dashboard is
    // '/dashboard' (defined by app/(app)/dashboard/page.tsx); the
    // adapter must use the canonical href so the URL doesn't 404
    // through the dynamic [appName]/[tabKey] page.
    expect(pickCloseFallbackHref(closingHrefs, remaining)).toBe('/dashboard');
  });

  it('returns the next non-dashboard survivor when the pinned Dashboard is itself in the closing set', () => {
    // Hypothetical edge case: if some caller closed the dashboard
    // tab (closeAppTabs skips pinned, but this helper is also a
    // candidate for individual-close refactors), the helper should
    // pick the next visible tab rather than /dashboard.
    const closingHrefs = new Set<string>([
      buildTabHref('core', 'dashboard'),
    ]);
    const remaining: Tab[] = [
      makeRealTab({
        id: 'tab-dashboard',
        kind: 'route-fixed',
        appName: 'core',
        tabSlug: 'dashboard',
        componentKey: 'DashboardPage',
        label: 'Dashboard',
        pinned: true,
        openedAt: 0,
        lastAccessedAt: 0,
      }),
      makeRealTab({
        id: 'tab-orders',
        appName: 'sellium',
        tabSlug: 'orders',
        componentKey: 'OrderPage',
        label: 'Pedidos',
        openedAt: 50,
        lastAccessedAt: 50,
      }),
    ];
    expect(pickCloseFallbackHref(closingHrefs, remaining)).toBe(
      buildTabHref('sellium', 'orders'),
    );
  });

  it('skips remaining tabs whose href is in the closing set', () => {
    // Edge case: every remaining tab shares its href with a closing
    // tab (shouldn't happen in practice but the helper must not loop
    // forever). Falls back to /dashboard.
    const closingHrefs = new Set<string>([
      buildTabHref('sellium', 'chat-console'),
    ]);
    const remaining: Tab[] = [
      makeRealTab({ id: 'tab-stale', tabSlug: 'chat-console' }),
    ];
    expect(pickCloseFallbackHref(closingHrefs, remaining)).toBe('/dashboard');
  });
});