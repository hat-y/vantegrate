// @vitest-environment jsdom
// Unit coverage for OpenAppsSidebar — the dashboard-only left-rail of
// currently-open Vantegrate apps. Contracts exercised:
//
//   (a) Zero open apps       -> renders nothing (the sidebar is dashboard-only;
//                              the global rail slot lives in AppShell now).
//   (b) One open app         -> shows label + count + link to first tab.
//   (c) Active route         -> paints the dot indicator when any of the app's
//                              tabs matches the current pathname.
//   (d) Pinned dashboard only -> renders nothing (the rail only surfaces
//                              catalog apps, not the core/dashboard tab).
//   (e) Link target          -> the row links to the first tab by SORT_ORDER,
//                              not the open tab (Salesforce-style primary action).

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, act } from '@testing-library/react';

// ---------------------------------------------------------------
// Mock next/navigation — controlled pathname + Link stub
// ---------------------------------------------------------------
let mockPathname = '/dashboard';

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
}));

// next/link is a passthrough in jsdom — render an <a> so we can read
// href and data-* attributes from the rendered output instead of
// touching the router.
vi.mock('next/link', () => ({
  __esModule: true,
  default: ({
    href,
    children,
    className,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
    [key: string]: unknown;
  }) =>
    React.createElement(
      'a',
      { href, className, ...rest },
      children,
    ),
}));

// ---------------------------------------------------------------
// Mock useTabs with a controlled state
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

const mockContext = {
  get state() {
    return mockTabsState;
  },
  openTabOrFocus: vi.fn(),
  openAppTabs: vi.fn(),
  closeTab: vi.fn(),
  closeAppTabs: vi.fn(),
  pinTab: vi.fn(),
  unpinTab: vi.fn(),
  moveTab: vi.fn(),
  activateTab: vi.fn(),
  reopenLastClosed: vi.fn(),
  clear: vi.fn(),
  hydrate: vi.fn(),
  dispatch: vi.fn(),
};

vi.mock('@/core/tabs/useTabs', () => ({
  useTabs: () => mockContext,
}));

// ---------------------------------------------------------------
// Import SUT after mocks are installed
// ---------------------------------------------------------------
import { OpenAppsSidebar } from '@/core/components/ui/OpenAppsSidebar';
import { SELLIUM_NAV } from '@/core/navigation/sellium';
import {
  resetNavigationStore,
  seedNavigationForTests,
} from '@/core/navigation/navigationStore';
import type { NavApp, NavTab } from '@/core/tabs/types';

function makeNavApp(
  overrides: Partial<NavApp> & { tabs?: NavTab[] } = {},
): NavApp {
  return {
    ID: overrides.ID ?? SELLIUM_NAV.ID,
    NAME: overrides.NAME ?? SELLIUM_NAV.NAME,
    LABEL: overrides.LABEL ?? SELLIUM_NAV.LABEL,
    ICON: overrides.ICON ?? SELLIUM_NAV.ICON,
    SORT_ORDER: overrides.SORT_ORDER ?? SELLIUM_NAV.SORT_ORDER,
    tabs: overrides.tabs ?? SELLIUM_NAV.tabs,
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

beforeEach(() => {
  seedNavigationForTests([SELLIUM_NAV]);
  mockPathname = '/dashboard';
  mockTabsState = { tabs: [] };
});

afterEach(() => {
  resetNavigationStore();
  cleanup();
  vi.clearAllMocks();
});

describe('OpenAppsSidebar — dashboard-only left rail', () => {
  it('(a) renders nothing when there are zero open tabs', () => {
    mockTabsState = { tabs: [] };

    const { container } = render(<OpenAppsSidebar />);

    // The sidebar is dashboard-only and only surfaces catalog apps.
    // With zero open tabs, the component must render nothing — the
    // AppShell reserves the dashboard's main column and there is no
    // global rail slot to fill.
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('open-apps-sidebar')).toBeNull();
    expect(screen.queryByTestId('open-apps-sidebar-row')).toBeNull();
  });

  it('(b) shows label, count badge and link to first tab when one app is open', () => {
    mockTabsState = {
      tabs: [
        makeTab({ id: 'tab-chat', appName: 'sellium', tabSlug: 'chat-console' }),
        makeTab({
          id: 'tab-customers',
          appName: 'sellium',
          tabSlug: 'customers',
          componentKey: 'CustomerPage',
          label: 'Clientes',
        }),
      ],
    };

    render(<OpenAppsSidebar />);

    // App label is visible.
    expect(screen.getByText('Sellium')).toBeTruthy();

    // Count badge: 2 of Sellium's tabs open.
    expect(screen.getByText('2')).toBeTruthy();

    // The row is a link to the first tab by SORT_ORDER (chat-console).
    const link = screen.getByRole('link', { name: /Sellium/ });
    expect(link.getAttribute('href')).toBe('/sellium/chat-console');
  });

  it('(c) paints the active dot when any of the app\u2019s tabs matches the current pathname', () => {
    // User is on Sellium chat-console — the Sellium row should show the
    // active dot because pathname matches one of its tabs.
    mockPathname = '/sellium/chat-console';
    mockTabsState = {
      tabs: [
        makeTab({ id: 'tab-chat', appName: 'sellium', tabSlug: 'chat-console' }),
      ],
    };

    render(<OpenAppsSidebar />);

    // The dot indicator must be present and announce the app is active.
    const dot = screen.getByTestId('open-apps-sidebar-active-dot');
    expect(dot).toBeTruthy();

    // And the sidebar should mark the row as active for styling/queries.
    const link = screen.getByRole('link', { name: /Sellium/ });
    expect(link.getAttribute('data-active')).toBe('true');
  });

  it('(d) renders nothing when only the pinned-dashboard core tab is open', () => {
    // The dashboard pinned tab is always in state.tabs but it is owned
    // by appName='core', which is NOT part of the catalog (catalog only
    // returns [SELLIUM_NAV]). So even with the dashboard pinned, no
    // catalog app matches any open tab and the sidebar stays empty.
    mockTabsState = {
      tabs: [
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
      ],
    };

    const { container } = render(<OpenAppsSidebar />);

    // No catalog app matches → sidebar renders nothing.
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('open-apps-sidebar')).toBeNull();
    expect(screen.queryByTestId('open-apps-sidebar-row')).toBeNull();
  });

  it('(e) uses the first tab (SORT_ORDER) as the link href, not the open tab', () => {
    mockTabsState = {
      tabs: [
        makeTab({
          id: 'tab-customers',
          appName: 'sellium',
          tabSlug: 'customers',
          componentKey: 'CustomerPage',
          label: 'Clientes',
        }),
      ],
    };

    render(<OpenAppsSidebar />);

    // Only customers is open, but the link must still resolve to the
    // first tab of the app (chat-console, SORT_ORDER 1), not the open one.
    const link = screen.getByRole('link', { name: /Sellium/ });
    expect(link.getAttribute('href')).toBe('/sellium/chat-console');
  });

  it('TRIANGULATE: omits the active dot when the open app has no tabs matching the current pathname', () => {
    // User is on /dashboard but Sellium has the chat-console tab open.
    // No tab of Sellium matches /dashboard, so no dot.
    mockPathname = '/dashboard';
    mockTabsState = {
      tabs: [
        makeTab({ id: 'tab-chat', appName: 'sellium', tabSlug: 'chat-console' }),
      ],
    };

    render(<OpenAppsSidebar />);

    // No active dot.
    expect(screen.queryByTestId('open-apps-sidebar-active-dot')).toBeNull();
    // And the row is still rendered (it just isn't active).
    const link = screen.getByRole('link', { name: /Sellium/ });
    expect(link.getAttribute('data-active')).toBeNull();
  });

  // We do not need the unused helper at runtime — but the test file
  // imports `makeNavApp` to mirror the production signature, so keep the
  // function referenced for tooling that flags unused-vars.
  void makeNavApp;
});

describe('OpenAppsSidebar — reacts to the navigation load', () => {
  it('stays empty until the backend navigation arrives, then shows the open app', () => {
    resetNavigationStore();
    mockTabsState = { tabs: [makeTab({ id: 'tab-chat' })] };
    const { container } = render(<OpenAppsSidebar />);
    expect(container.firstChild).toBeNull();

    act(() => {
      seedNavigationForTests([SELLIUM_NAV]);
    });

    expect(container.firstChild).not.toBeNull();
    expect(screen.getByText(SELLIUM_NAV.LABEL)).toBeTruthy();
  });
});
