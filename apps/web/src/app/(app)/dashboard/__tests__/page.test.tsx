// @vitest-environment jsdom
// Dashboard `/dashboard` page contract — single-column layout (no left rail).
//
// The dashboard mounts ONLY <TabPlaceholder />. The previous local
// `OpenAppsSidebar` mount was removed in P1.13; the module itself
// was deleted from `src/custom/components/`. AppShell never owned
// the rail either — it surfaces the active-app context through
// the `ActiveAppBadge` slot in the second header instead.

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';

afterEach(() => cleanup());

// Mock next/navigation — the dashboard does not read pathname,
// but a deterministic value keeps the render path stable across runs.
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

// Seed tab store with a single non-pinned Sellium tab. This is the
// brand-new-session state we want for the structural assertions below;
// the test only checks the dashboard page's single-column layout,
// not the tab store's contents.
const mockTabs = {
  state: {
    tabs: [
      {
        id: 'tab-chat',
        kind: 'route-resolved' as const,
        appName: 'sellium',
        tabSlug: 'chat-console',
        componentKey: 'SelliumChatConsolePage',
        label: 'Chat Console',
        pinned: false,
        openedAt: 100,
        lastAccessedAt: 200,
        membershipVersion: { counter: 1, actorId: 'test' },
      },
    ],
    activeTabId: 'tab-chat',
    capModalPending: null,
    tombstones: [],
    lastSeenByActor: {},
    localLamport: 1,
  },
  dispatch: vi.fn(),
  openTabOrFocus: vi.fn(),
  openAppTabs: vi.fn(),
  closeTab: vi.fn(),
  pinTab: vi.fn(),
  unpinTab: vi.fn(),
  moveTab: vi.fn(),
  activateTab: vi.fn(),
  reopenLastClosed: vi.fn(),
  clear: vi.fn(),
  hydrate: vi.fn(),
};

vi.mock('@/core/tabs/useTabs', () => ({
  useTabs: () => mockTabs,
}));

import DashboardPage from '../page';

describe('Dashboard page — single-column layout (no left rail)', () => {
  // Contract (post P1.13):
  //   - The dashboard mounts ONLY <TabPlaceholder />, no
  //     OpenAppsSidebar rail. The active-app context is already
  //     surfaced globally via the ActiveAppBadge slot in AppShell's
  //     second header, so a dashboard-local rail is redundant and
  //     bloats the resting layout.
  //   - AppShell does not render OpenAppsSidebar either — verified
  //     statically by reading the AppShell module source.

  beforeEach(() => {
    mockPathname = '/dashboard';
  });

  it('dashboard page is single-column: it does NOT mount OpenAppsSidebar', () => {
    // RED — prior rounds reintroduced a local OpenAppsSidebar mount with
    // className="w-56 flex-shrink-0". The user-facing layout change
    // drops the rail entirely; the page must NOT mount it.
    const { container } = render(<DashboardPage />);

    const rail = container.querySelector('[data-testid="open-apps-sidebar"]');
    expect(rail).toBeNull();
  });

  it('dashboard page renders its full body content (KPI cards + charts)', () => {
    render(<DashboardPage />);

    // The dashboard ships a full Sellium overview: page header + KPI grid.
    // It must render its own body content without a left rail wrapping it.
    expect(screen.queryByText(/Dashboard General/i)).not.toBeNull();
    expect(screen.queryByText(/Ingresos Totales/i)).not.toBeNull();
  });

  it('TRIANGULATE: AppShell does not import or render OpenAppsSidebar either', () => {
    // The dashboard is the only candidate for a local rail mount,
    // and even that mount is gone now. AppShell is verified
    // statically to make sure no global rail regressed.
    const src = fs.readFileSync(
      path.join(__dirname, '..', '..', 'AppShell.tsx'),
      'utf8',
    );
    expect(src).not.toMatch(/OpenAppsSidebar/);
  });
});
