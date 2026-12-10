// @vitest-environment jsdom
// Unit coverage for ActiveAppBadge — the Salesforce-style "one active app
// at a time" pill that sits next to the workspace tab bar in the second
// header of AppShell. Contracts exercised:
//
//   (a) Zero open apps               -> renders nothing (no active context).
//   (b) One app open                 -> pill with the app icon + label.
//   (c) Multiple apps open           -> shows the most-recently-accessed one
//                                       only (single-active semantics).
//   (d) Only pinned dashboard open   -> renders nothing (core/dashboard is
//                                       not a catalog app).
//   (e) Icon fallback                -> when app.ICON is null, renders the
//                                       first letter of LABEL uppercased.

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen, act } from '@testing-library/react';

// ---------------------------------------------------------------
// Mock the catalog so we can inject a hypothetical second app for the
// "two apps open" test. The component reads TABS_CONFIG.catalog('admin')
// during render; replacing the module export lets us drive the
// catalog state without touching src/core/navigation/sellium.ts.
// ---------------------------------------------------------------
import { SELLIUM_NAV } from '@/core/navigation/sellium';
import type { NavApp, NavTab } from '@/core/tabs/types';

import {
  resetNavigationStore,
  seedNavigationForTests,
} from '@/core/navigation/navigationStore';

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
// Import SUT after mocks are installed.
// We don't import next/navigation — the badge doesn't read pathname.
// ---------------------------------------------------------------
import { ActiveAppBadge } from '@/core/components/ui/ActiveAppBadge';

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

function makeOtherAppNav(overrides: Partial<NavApp> = {}): NavApp {
  const tabs: NavTab[] = overrides.tabs ?? [
    {
      ID: 'tab-arconte-overview',
      APP_ID: 'app-arconte',
      LABEL: 'Overview',
      COMPONENT_KEY: 'ArconteOverviewPage',
      SORT_ORDER: 1,
      SLUG: 'overview',
    },
    {
      ID: 'tab-arconte-detail',
      APP_ID: 'app-arconte',
      LABEL: 'Detail',
      COMPONENT_KEY: 'ArconteDetailPage',
      SORT_ORDER: 2,
      SLUG: 'detail',
    },
  ];
  return {
    ID: 'app-arconte',
    NAME: 'arconte',
    LABEL: 'Arconte',
    ICON: 'arconte',
    SORT_ORDER: 2,
    tabs,
    ...overrides,
  };
}

beforeEach(() => {
  mockTabsState = { tabs: [] };
  seedNavigationForTests([SELLIUM_NAV]);
});

afterEach(() => {
  resetNavigationStore();
  cleanup();
  vi.clearAllMocks();
});

describe('ActiveAppBadge — single-active-app pill', () => {
  it('(a) renders nothing when there are zero open apps', () => {
    mockTabsState = { tabs: [] };

    const { container } = render(<ActiveAppBadge />);

    // No active app → no badge.
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('active-app-badge')).toBeNull();
  });

  it('(b) shows a pill with icon + label when one app (sellium) is open', () => {
    mockTabsState = {
      tabs: [
        makeTab({ id: 'tab-chat', appName: 'sellium', tabSlug: 'chat-console' }),
      ],
    };

    render(<ActiveAppBadge />);

    const badge = screen.getByTestId('active-app-badge');
    expect(badge).toBeTruthy();
    expect(badge.getAttribute('data-app-id')).toBe('sellium');

    // The badge carries the app label.
    expect(screen.getByText('Sellium')).toBeTruthy();

    // The icon slot is rendered. AppIcon name=chat_bubble renders an
    // <svg role="img" aria-label="Sellium">; we look for the svg.
    const svg = badge.querySelector('svg');
    expect(svg).toBeTruthy();
  });

  it('(c) shows ONLY the most-recently-accessed app when multiple apps are open', () => {
    seedNavigationForTests([SELLIUM_NAV, makeOtherAppNav()]);

    // Sellium accessed at 200, Arconte accessed at 100. Arconte is
    // OLDER, so Sellium should win (highest lastAccessedAt).
    mockTabsState = {
      tabs: [
        makeTab({
          id: 'tab-arconte',
          appName: 'arconte',
          tabSlug: 'overview',
          componentKey: 'ArconteOverviewPage',
          label: 'Overview',
          openedAt: 50,
          lastAccessedAt: 100,
        }),
        makeTab({
          id: 'tab-chat',
          appName: 'sellium',
          tabSlug: 'chat-console',
          openedAt: 150,
          lastAccessedAt: 200,
        }),
      ],
    };

    render(<ActiveAppBadge />);

    const badge = screen.getByTestId('active-app-badge');
    expect(badge).toBeTruthy();
    expect(badge.getAttribute('data-app-id')).toBe('sellium');
    expect(screen.getByText('Sellium')).toBeTruthy();

    // Only ONE badge is rendered.
    expect(screen.queryAllByTestId('active-app-badge')).toHaveLength(1);

    // And the loser (Arconte) is NOT rendered.
    expect(screen.queryByText('Arconte')).toBeNull();
  });

  it('TRIANGULATE: picks the other app when it has the higher lastAccessedAt', () => {
    // Mirror of (c) but flip the timestamps: Arconte is newer.
    seedNavigationForTests([SELLIUM_NAV, makeOtherAppNav()]);

    mockTabsState = {
      tabs: [
        makeTab({
          id: 'tab-arconte',
          appName: 'arconte',
          tabSlug: 'overview',
          componentKey: 'ArconteOverviewPage',
          label: 'Overview',
          openedAt: 50,
          lastAccessedAt: 999,
        }),
        makeTab({
          id: 'tab-chat',
          appName: 'sellium',
          tabSlug: 'chat-console',
          openedAt: 150,
          lastAccessedAt: 100,
        }),
      ],
    };

    render(<ActiveAppBadge />);

    const badge = screen.getByTestId('active-app-badge');
    expect(badge.getAttribute('data-app-id')).toBe('arconte');
    expect(screen.getByText('Arconte')).toBeTruthy();
  });

  it('(d) renders nothing when only the pinned-dashboard core tab is open', () => {
    // The dashboard pinned tab lives at appName='core' which is NOT in
    // the catalog (catalog only returns [SELLIUM_NAV]). So no catalog
    // app has any open tabs and the badge stays empty.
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

    const { container } = render(<ActiveAppBadge />);

    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('active-app-badge')).toBeNull();
  });

  it('(e) renders the LABEL[0] uppercase letter when app.ICON is null', () => {
    // Build a catalog app whose ICON is null to force the fallback path.
    const noIconApp: NavApp = {
      ID: 'app-noicon',
      NAME: 'noicon',
      LABEL: 'Noicon',
      ICON: null,
      SORT_ORDER: 3,
      tabs: [
        {
          ID: 'tab-noicon-home',
          APP_ID: 'app-noicon',
          LABEL: 'Home',
          COMPONENT_KEY: 'NoiconHomePage',
          SORT_ORDER: 1,
          SLUG: 'home',
        },
      ],
    };
    seedNavigationForTests([noIconApp]);

    mockTabsState = {
      tabs: [
        makeTab({
          id: 'tab-noicon',
          appName: 'noicon',
          tabSlug: 'home',
          componentKey: 'NoiconHomePage',
          label: 'Home',
        }),
      ],
    };

    render(<ActiveAppBadge />);

    const badge = screen.getByTestId('active-app-badge');
    expect(badge).toBeTruthy();
    expect(badge.getAttribute('data-app-id')).toBe('noicon');

    // Label still present.
    expect(screen.getByText('Noicon')).toBeTruthy();

    // Icon fallback: the first letter uppercased.
    expect(screen.getByText('N')).toBeTruthy();

    // No SVG emitted (AppIcon returns null for unknown/null names).
    expect(badge.querySelector('svg')).toBeNull();
  });
});

describe('ActiveAppBadge — reacts to the navigation load', () => {
  it('renders nothing until the backend navigation arrives, then shows the active app', () => {
    resetNavigationStore();
    mockTabsState = {
      tabs: [
        {
          id: 'tab-chat',
          kind: 'route-resolved',
          appName: 'sellium',
          tabSlug: 'chat-console',
          componentKey: 'SelliumChatConsolePage',
          label: 'Chat Console',
          pinned: false,
          openedAt: 100,
          lastAccessedAt: 100,
          membershipVersion: { counter: 1, actorId: 'test' },
        },
      ],
    };
    const { container } = render(<ActiveAppBadge />);
    expect(container.firstChild).toBeNull();

    act(() => {
      seedNavigationForTests([SELLIUM_NAV]);
    });

    expect(screen.getByTestId('active-app-badge').getAttribute('data-app-id')).toBe('sellium');
  });
});
