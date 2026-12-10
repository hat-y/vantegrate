// @vitest-environment jsdom
// Regression coverage for the Chat Console lifecycle bug:
// TabsAutoTrack's effect must depend only on navigation (pathname +
// stable dispatcher), not on state.tabs. Otherwise closing a tab
// re-fires the effect, the dedup-check reads the now-empty state,
// and the tab is silently reopened.

import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';

// ---------------------------------------------------------------
// Mock next/navigation with a controlled pathname + router
// ---------------------------------------------------------------
let mockPathname = '/';
const mockPush = vi.fn();
const mockUseRouter = vi.fn(() => ({
  push: mockPush,
  replace: vi.fn(),
  prefetch: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => mockUseRouter(),
}));

// ---------------------------------------------------------------
// Mock persistence so the real TabsProvider can hydrate without
// touching localStorage
// ---------------------------------------------------------------
const mockReadPersisted = vi.fn();
const mockWritePersisted = vi.fn();
const mockClearPersisted = vi.fn();

vi.mock('@/core/tabs/persistence', () => ({
  readPersisted: (...args: unknown[]) => mockReadPersisted(...args),
  writePersisted: (...args: unknown[]) => mockWritePersisted(...args),
  clearPersisted: (...args: unknown[]) => mockClearPersisted(...args),
}));

vi.mock('@/core/tabs/broadcast', async () => {
  const actual = await vi.importActual<typeof import('@/core/tabs/broadcast')>(
    '@/core/tabs/broadcast',
  );
  return {
    ...actual,
    getChannelCtor: () => undefined, // disable BroadcastChannel in jsdom
  };
});

// ---------------------------------------------------------------
// Capture the latest context value from a real TabsProvider
// ---------------------------------------------------------------
import {
  resetNavigationStore,
  seedNavigationForTests,
} from '@/core/navigation/navigationStore';
import { SELLIUM_NAV as SEED_SELLIUM_NAV } from '@/core/navigation/sellium';
import { TabsIntegration } from '@/core/components/ui/TabsIntegration';
import { useTabs } from '@/core/tabs/useTabs';
import type { TabsContextValue } from '@/core/tabs/TabsProvider';

interface HarnessProps {
  capture: (ctx: TabsContextValue) => void;
}

function Harness({ capture }: HarnessProps): React.ReactElement | null {
  const ctx = useTabs();
  useEffect(() => {
    capture(ctx);
  });
  return null;
}

/**
 * Host wrapper that keeps an internal tick counter. Bumping the tick
 * forces a re-render of the TabsIntegration subtree so the mocked
 * `usePathname` is re-read. This is how we drive pathname changes
 * through React's reconciliation in jsdom tests.
 */
function Host({
  capture,
}: {
  capture: (ctx: TabsContextValue) => void;
}): React.ReactElement {
  return React.createElement(
    TabsIntegration,
    null,
    React.createElement(Harness, { capture }),
  );
}

interface RenderResult {
  captured: { current: TabsContextValue | null };
  rerender: (nextTick: number) => void;
  unmount: () => void;
}

function renderWithTick(
  initialTick: number,
): RenderResult {
  const captured: { current: TabsContextValue | null } = { current: null };
  const captureFn = (ctx: TabsContextValue): void => {
    captured.current = ctx;
  };
  // The `initialTick` parameter is kept for API symmetry with
  // rerender, but the Host component itself no longer needs the
  // value because we no longer render a tick-tagged span (we just
  // need any state churn to drive a re-render, and bumping the
  // closure variable above is enough).
  void initialTick;
  const { rerender: rtlRerender, unmount } = render(
    React.createElement(Host, { capture: captureFn }),
  );
  return {
    captured,
    rerender: (nextTick: number) => {
      void nextTick;
      rtlRerender(
        React.createElement(Host, { capture: captureFn }),
      );
    },
    unmount,
  };
}

beforeEach(() => {
  seedNavigationForTests([SEED_SELLIUM_NAV]);
  mockPathname = '/';
  mockReadPersisted.mockReturnValue({ shape: null, evictionReason: 'absent' });
  mockPush.mockClear();
});

afterEach(() => {
  resetNavigationStore();
  cleanup();
  vi.clearAllMocks();
});

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
}

describe('TabsAutoTrack — Chat Console lifecycle regression', () => {
  it('closing the chat-console tab does NOT reopen it after re-render', async () => {
    mockPathname = '/sellium/chat-console';
    const { captured, rerender } = renderWithTick(0);
    await flush();

    // Sanity: TabsAutoTrack opened the chat-console tab on first paint
    expect(captured.current).not.toBeNull();
    const initialChat = captured.current!.state.tabs.find(
      (t) => t.tabSlug === 'chat-console',
    );
    expect(initialChat).toBeDefined();

    // Close the tab via the store dispatcher
    await act(async () => {
      captured.current!.closeTab(initialChat!.id);
    });
    await flush();

    // Tab is gone after explicit close
    expect(
      captured.current!.state.tabs.find((t) => t.tabSlug === 'chat-console'),
    ).toBeUndefined();

    // Force re-renders (state changes that don't touch pathname). If
    // `state.tabs` is in the effect deps the effect re-runs and the
    // tab silently reappears. The fix removes state.tabs from deps,
    // so the tab must stay closed.
    for (let i = 1; i <= 3; i++) {
      await act(async () => {
        rerender(i);
      });
      await flush();
    }

    expect(
      captured.current!.state.tabs.find((t) => t.tabSlug === 'chat-console'),
    ).toBeUndefined();
  });

  it('TRIANGULATE: navigating to a new pathname still opens the new tab', async () => {
    mockPathname = '/sellium/customers';
    const { captured, rerender } = renderWithTick(0);
    await flush();
    expect(
      captured.current!.state.tabs.find((t) => t.tabSlug === 'customers'),
    ).toBeDefined();

    // Navigate to chat-console: must open the new tab.
    mockPathname = '/sellium/chat-console';
    await act(async () => {
      rerender(1);
    });
    await flush();

    expect(
      captured.current!.state.tabs.find((t) => t.tabSlug === 'chat-console'),
    ).toBeDefined();
  });

  it('TRIANGULATE: closing chat-console keeps an unrelated tab untouched', async () => {
    mockPathname = '/sellium/chat-console';
    const { captured, rerender } = renderWithTick(0);
    await flush();
    const chat = captured.current!.state.tabs.find(
      (t) => t.tabSlug === 'chat-console',
    );
    expect(chat).toBeDefined();

    // Programmatically open a second tab via the store (mimics the
    // user navigating to a different route before the close).
    await act(async () => {
      captured.current!.openTabOrFocus({
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'customers',
        componentKey: 'CustomerPage',
        label: 'Clientes',
        pinned: false,
      });
      rerender(1);
    });
    await flush();

    expect(
      captured.current!.state.tabs.find((t) => t.tabSlug === 'customers'),
    ).toBeDefined();

    // Close chat-console
    await act(async () => {
      captured.current!.closeTab(chat!.id);
      rerender(2);
    });
    await flush();

    // Customers must still be there; chat-console must NOT reopen
    expect(
      captured.current!.state.tabs.find((t) => t.tabSlug === 'customers'),
    ).toBeDefined();
    expect(
      captured.current!.state.tabs.find((t) => t.tabSlug === 'chat-console'),
    ).toBeUndefined();
  });
});
