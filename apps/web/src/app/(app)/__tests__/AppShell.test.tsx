// @vitest-environment jsdom
/* eslint-disable react/no-children-prop -- React.createElement with TS requires children in props for functional components */
import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';

import {
  resetNavigationStore,
  seedNavigationForTests,
} from '@/core/navigation/navigationStore';
import { SELLIUM_NAV } from '@/core/navigation/sellium';

afterEach(() => {
  resetNavigationStore();
  cleanup();
});

// Mock next/navigation. The default test renders the /sellium/chat-console
// authenticated route so we cover (c) — the badge slot is global in
// AppShell and must show up on a non-dashboard route too. Individual tests
// override the pathname to exercise the "appears everywhere" contract.
let mockPathname = '/sellium/chat-console';

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

// Mock next/link
vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    ...props
  }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...props }, children),
}));

// ---------------------------------------------------------------
// Mock useTabs with a controlled state. The Dashboard lives in the
// store (seeded by pinnedSeed in tabs-config.ts), so any AppShell
// test must include it in state.tabs to render the row.
// ---------------------------------------------------------------
const mockTabs = {
  state: {
    tabs: [
      {
        id: 'pinned-dashboard',
        kind: 'route-fixed' as const,
        appName: 'core',
        tabSlug: 'dashboard',
        componentKey: 'DashboardPage',
        label: 'Dashboard',
        pinned: true,
        openedAt: 0,
        lastAccessedAt: 0,
        membershipVersion: { counter: 1, actorId: 'test' },
      },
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

// Variant with NO open catalog app — only the pinned-dashboard core tab.
const mockTabsEmpty: typeof mockTabs = {
  state: {
    tabs: [
      {
        id: 'pinned-dashboard',
        kind: 'route-fixed' as const,
        appName: 'core',
        tabSlug: 'dashboard',
        componentKey: 'DashboardPage',
        label: 'Dashboard',
        pinned: true,
        openedAt: 0,
        lastAccessedAt: 0,
        membershipVersion: { counter: 1, actorId: 'test' },
      },
    ],
    activeTabId: 'pinned-dashboard',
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

let currentMockTabs: typeof mockTabs = mockTabs;

vi.mock('@/core/tabs/useTabs', () => ({
  useTabs: () => currentMockTabs,
}));

// Mock JWT interceptor
vi.mock('@/core/tabs/hooks/useLogoutCleanup', () => ({
  installJwt401Interceptor: () => () => {},
}));

// Mock heavy child components
vi.mock('@/core/components/SuiteBarIcons', () => ({
  SuiteBarIcons: () => null,
}));

vi.mock('@/core/components/AppLauncher', () => ({
  AppLauncher: () => null,
}));

import AppShell from '../AppShell';

describe('AppShell onPin/onUnpin wiring', () => {
  it('RED: onPin not yet wired — no Fijar button for Leads tab', () => {
    render(
      React.createElement(
        AppShell,
        { username: 'test', profile: 'admin', canManageSetup: true, children: React.createElement('div', null, 'content') },
      ),
    );

    expect(screen.getByTestId('workspace-tab-bar')).toBeTruthy();
    expect(screen.getByText('Chat Console')).toBeTruthy();
    expect(screen.getByText('Dashboard')).toBeTruthy();

    // RED: Currently FAILS because onPin/onUnpin are not passed,
    // so no "Fijar Leads" button exists. After GREEN, this passes.
    expect(screen.getByLabelText('Fijar Chat Console')).toBeTruthy();
  });

  it('the logo goes to the landing route (/inicio), not to a fake dashboard', () => {
    render(
      React.createElement(
        AppShell,
        { username: 'test', profile: 'admin', canManageSetup: true, children: React.createElement('div', null, 'content') },
      ),
    );

    const logo = screen.getByLabelText('Volver al inicio');
    expect(logo.getAttribute('href')).toBe('/inicio');
  });
});

describe('AppShell second header — ActiveAppBadge slot (Salesforce-style app-launcher indicator)', () => {
  // Contract:
  //   - The ActiveAppBadge sits in AppShell's second header (sticky top-12,
  //     h-16) to the LEFT of the workspace tab bar.
  //   - It surfaces the currently-active catalog app's icon + label so
  //     the user always knows which app context they're in.
  //   - The slot itself is ALWAYS present in the DOM, even when no
  //     catalog app qualifies — so the workspace tab bar doesn't shift
  //     when an app opens or closes.
  //   - The slot is GLOBAL: it appears on every authenticated route
  //     (dashboard AND app tabs).

  beforeEach(() => {
    seedNavigationForTests([SELLIUM_NAV]);
    currentMockTabs = mockTabs;
    mockPathname = '/sellium/chat-console';
  });

  it('(a) RED: renders ActiveAppBadge next to the workspace tab bar when a catalog app has open non-pinned tabs', () => {
    // The mockTabs fixture has sellium/chat-console open (non-pinned),
    // so the badge must surface Sellium next to the workspace tab bar.
    render(
      React.createElement(
        AppShell,
        {
          username: 'test',
          profile: 'admin',
          canManageSetup: true,
          children: React.createElement('div', { 'data-testid': 'page-content' }, 'content'),
        },
      ),
    );

    // Workspace tab bar must still render.
    expect(screen.getByTestId('workspace-tab-bar')).toBeTruthy();

    // RED: AppShell currently does not import ActiveAppBadge — the
    // badge slot is empty. After GREEN, the badge must show Sellium.
    const badge = screen.getByTestId('active-app-badge');
    expect(badge).toBeTruthy();
    expect(badge.getAttribute('data-app-id')).toBe('sellium');
    expect(screen.getByText('Sellium')).toBeTruthy();
  });

  it('(b) RED: badge slot is present but empty when no catalog app has open non-pinned tabs', () => {
    // Only the pinned-dashboard core tab is open — no catalog app
    // qualifies (sellium has zero open tabs in this state).
    currentMockTabs = mockTabsEmpty;

    render(
      React.createElement(
        AppShell,
        {
          username: 'test',
          profile: 'admin',
          canManageSetup: true,
          children: React.createElement('div', { 'data-testid': 'page-content' }, 'content'),
        },
      ),
    );

    // The slot itself is reserved — wrapper present in DOM.
    const slot = screen.getByTestId('active-app-badge-slot');
    expect(slot).toBeTruthy();

    // But the badge inside is absent (no qualifying app).
    expect(screen.queryByTestId('active-app-badge')).toBeNull();
  });

  it('(c) appears on a non-dashboard authenticated route (e.g. /sellium/chat-console) — proves the slot is global in AppShell, not local', () => {
    // mockPathname is already /sellium/chat-console (set in beforeEach).
    // The badge must surface Sellium on this route, the same way it
    // would on /dashboard. If the slot were local to the dashboard
    // page, this assertion would fail.
    render(
      React.createElement(
        AppShell,
        {
          username: 'test',
          profile: 'admin',
          canManageSetup: true,
          children: React.createElement('div', { 'data-testid': 'page-content' }, 'content'),
        },
      ),
    );

    expect(screen.getByTestId('workspace-tab-bar')).toBeTruthy();
    expect(screen.getByTestId('active-app-badge')).toBeTruthy();
    expect(screen.getByTestId('active-app-badge').getAttribute('data-app-id')).toBe('sellium');
  });

  it('TRIANGULATE (i): AppShell does NOT import or render OpenAppsSidebar directly — the dashboard owns that mount', () => {
    // The global rail was reverted. AppShell no longer reserves a slot
    // for the dashboard's local OpenAppsSidebar mount. The sidebar
    // must come from app/(app)/dashboard/page.tsx, NOT from here.
    render(
      React.createElement(
        AppShell,
        {
          username: 'test',
          profile: 'admin',
          canManageSetup: true,
          children: React.createElement('div', { 'data-testid': 'page-content' }, 'content'),
        },
      ),
    );

    // The OpenAppsSidebar testid must NOT be in the DOM.
    expect(screen.queryByTestId('open-apps-sidebar')).toBeNull();
    expect(screen.queryByTestId('open-apps-sidebar-row')).toBeNull();
  });

  it('TRIANGULATE (iii): the badge slot is ALWAYS reserved — even on a brand-new session with no open tabs', () => {
    // The slot wrapper is present in the DOM regardless of whether the
    // badge inside renders anything. This prevents layout shift when
    // the user opens or closes their first app tab.
    currentMockTabs = mockTabsEmpty;

    render(
      React.createElement(
        AppShell,
        {
          username: 'test',
          profile: 'admin',
          canManageSetup: true,
          children: React.createElement('div', { 'data-testid': 'page-content' }, 'content'),
        },
      ),
    );

    const slot = screen.getByTestId('active-app-badge-slot');
    expect(slot).toBeTruthy();

    // The slot sits in the second header (sticky top-12 z-40). It must
    // be a child of that header so the workspace tab bar always has the
    // badge area to its left.
    const tabBar = screen.getByTestId('workspace-tab-bar');
    expect(slot.compareDocumentPosition(tabBar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('TRIANGULATE: AppShell wraps children in a single semantic <section role="tabpanel">, not a flex layout row (the dashboard owns the rail layout)', () => {
    // The previous (rejected) worker round wrapped main with
    //   <div className="flex gap-6"><OpenAppsSidebar/>{children}</div>
    // We reverted that — AppShell now wraps {children} in a single
    // semantic <section role="tabpanel"> for the W3C ARIA APG tabs
    // contract. The dashboard page is still responsible for its own
    // rail layout (it mounts OpenAppsSidebar locally).
    render(
      React.createElement(
        AppShell,
        {
          username: 'test',
          profile: 'admin',
          canManageSetup: true,
          children: React.createElement('div', { 'data-testid': 'page-content' }, 'content'),
        },
      ),
    );

    const page = screen.getByTestId('page-content');
    // The page is wrapped in the tabpanel section, which lives
    // directly inside <main>. NOT inside a flex gap-6 wrapper.
    expect(page.parentElement?.tagName.toLowerCase()).toBe('section');
    expect(page.parentElement?.getAttribute('role')).toBe('tabpanel');
    expect(page.closest('main')).not.toBeNull();
  });

});
describe('AppShell ARIA tabpanel wrapper (P0.2)', () => {
  // Contract (W3C ARIA APG tabs pattern, manual activation):
  //   The main panel is wrapped in <section role="tabpanel"> so the
  //   workspace tab bar's aria-controls="workspace-tab-panel" points
  //   at a real panel element. The panel exposes a stable id and
  //   tabindex="0" so it's programmatically focusable. The
  //   aria-labelledby points at the active tab's id (the pill id),
  //   so screen readers announce "Tab Chat Console, tab panel".

  beforeEach(() => {
    currentMockTabs = mockTabs;
    mockPathname = '/sellium/chat-console';
  });

  it('wraps {children} in <section role="tabpanel"> with id="workspace-tab-panel"', () => {
    render(
      React.createElement(AppShell, {
        username: 'test',
        profile: 'admin',
          canManageSetup: true,
        children: React.createElement('div', { 'data-testid': 'page-content' }, 'content'),
      }),
    );

    const panel = document.getElementById('workspace-tab-panel');
    expect(panel).not.toBeNull();
    expect(panel!.getAttribute('role')).toBe('tabpanel');
    const page = screen.getByTestId('page-content');
    expect(panel!.contains(page)).toBe(true);
  });

  it('the tabpanel has tabindex="0" (programmatically focusable)', () => {
    render(
      React.createElement(AppShell, {
        username: 'test',
        profile: 'admin',
          canManageSetup: true,
        children: React.createElement('div', null, 'content'),
      }),
    );

    const panel = document.getElementById('workspace-tab-panel');
    expect(panel!.getAttribute('tabindex')).toBe('0');
  });

  it('the tabpanel has aria-labelledby pointing at the active pill id', () => {
    render(
      React.createElement(AppShell, {
        username: 'test',
        profile: 'admin',
          canManageSetup: true,
        children: React.createElement('div', null, 'content'),
      }),
    );

    const panel = document.getElementById('workspace-tab-panel');
    const labelledby = panel!.getAttribute('aria-labelledby');
    // mockTabs has tab-chat active (pathname=/sellium/chat-console).
    expect(labelledby).toBe('tab-chat');

    // The active pill exists with that id.
    const activePill = document.getElementById('tab-chat');
    expect(activePill).not.toBeNull();
  });
});

describe('AppShell second header (P1.8 + P1.11) — <nav> wrapper with hidden md:flex', () => {
  // The workspace tab bar wrapper switches from a generic <div role="region">
  // to a semantic <nav aria-label="...">. The wrapper is hidden on
  // mobile (<sm) and shown at md+ — the AppLauncher's dropdown is the
  // mobile affordance for accessing tabs.

  beforeEach(() => {
    currentMockTabs = mockTabs;
    mockPathname = '/sellium/chat-console';
  });

  it('renders the workspace bar wrapper as a <nav> with the workspace aria-label', () => {
    render(
      React.createElement(AppShell, {
        username: 'test',
        profile: 'admin',
          canManageSetup: true,
        children: React.createElement('div', null, 'content'),
      }),
    );

    const nav = screen.getByRole('navigation', {
      name: 'Pestañas de trabajo',
    });
    expect(nav).toBeTruthy();
  });

  it('the bar wrapper has the mobile-hidden responsive classes (hidden md:flex)', () => {
    render(
      React.createElement(AppShell, {
        username: 'test',
        profile: 'admin',
          canManageSetup: true,
        children: React.createElement('div', null, 'content'),
      }),
    );

    const nav = screen.getByRole('navigation', {
      name: 'Pestañas de trabajo',
    });
    expect(nav.className).toMatch(/\bhidden\b/);
    expect(nav.className).toMatch(/\bmd:flex\b/);
  });
});

describe('AppShell Setup entry (setup:manage from /me, never the profile label)', () => {
  const shell = (props: { profile: string; canManageSetup: boolean }) =>
    render(
      React.createElement(AppShell, {
        username: 'test',
        ...props,
        children: React.createElement('div', null, 'content'),
      }),
    );

  it('shows the Setup gear with setup:manage even when the profile is not "admin"', () => {
    shell({ profile: 'user', canManageSetup: true });
    expect(screen.getByTestId('suite-bar-setup')).toBeTruthy();
  });

  it('hides the Setup gear without setup:manage even when the profile says "admin"', () => {
    shell({ profile: 'admin', canManageSetup: false });
    expect(screen.queryByTestId('suite-bar-setup')).toBeNull();
  });

  it('the "Configuración" account-menu entry is present with setup:manage', () => {
    shell({ profile: 'admin', canManageSetup: true });
    fireEvent.click(screen.getByRole('button', { name: /^Cuenta de test/ }));
    const menu = screen.getByRole('menu', { name: 'Menú de cuenta' });
    const entry = within(menu).getByRole('menuitem', { name: 'Configuración' });
    expect(entry.getAttribute('href')).toBe('/setup');
  });

  it('the "Configuración" account-menu entry is absent without setup:manage', () => {
    shell({ profile: 'admin', canManageSetup: false });
    fireEvent.click(screen.getByRole('button', { name: /^Cuenta de test/ }));
    const menu = screen.getByRole('menu', { name: 'Menú de cuenta' });
    expect(within(menu).queryByRole('menuitem', { name: 'Configuración' })).toBeNull();
    expect(screen.queryByTestId('suite-bar-setup')).toBeNull();
  });
});

describe('AppShell VantiOS', () => {
  // The layout passes `vantios` only for a licensed tenant whose user holds tool.vantios:execute
  // (layouts.test.tsx); the shell mounts the chat exactly when it is told so.
  it('keeps the chat off the shell unless the layout allows VantiOS (licence and grant)', () => {
    render(
      React.createElement(AppShell, {
        username: 'test',
        profile: 'user',
        canManageSetup: false,
        children: React.createElement('div', null, 'content'),
      }),
    );
    expect(screen.queryByRole('button', { name: 'Abrir VantiOS' })).toBeNull();
    cleanup();
    render(
      React.createElement(AppShell, {
        username: 'test',
        profile: 'user',
        canManageSetup: false,
        vantios: true,
        children: React.createElement('div', null, 'content'),
      }),
    );
    expect(screen.getByRole('button', { name: 'Abrir VantiOS' })).toBeTruthy();
  });
});

describe('AppShell «Ver como» banner (login-as S5)', () => {
  beforeEach(() => {
    currentMockTabs = mockTabs;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ success: true, expiresIn: 900 }), { status: 200 })),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows the banner with the viewed person when /me reports actingAs', () => {
    render(
      React.createElement(AppShell, {
        username: 'Ana',
        profile: 'user',
        canManageSetup: false,
        actingAsName: 'Ana Pérez',
        children: React.createElement('div', null, 'content'),
      }),
    );
    const banner = screen.getByRole('region', { name: 'Sesión «Ver como»' });
    expect(banner.textContent).toContain('Estás viendo como Ana Pérez');
    expect(within(banner).getByRole('button', { name: 'Salir' })).toBeTruthy();
  });

  it('shows no banner in an ordinary session', () => {
    render(
      React.createElement(AppShell, {
        username: 'Ana',
        profile: 'user',
        canManageSetup: false,
        children: React.createElement('div', null, 'content'),
      }),
    );
    expect(screen.queryByRole('region', { name: 'Sesión «Ver como»' })).toBeNull();
  });
});
