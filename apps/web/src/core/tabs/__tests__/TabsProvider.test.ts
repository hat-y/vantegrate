// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { useEffect } from 'react';
import { render, act } from '@testing-library/react';
import { TabsProvider, useTabs } from '../TabsProvider';
import type { TabsContextValue, TabsProviderProps } from '../TabsProvider';
import type { TabsConfig, TabsPersistedShape, Tab } from '../types';

// ---------------------------------------------------------------
// Mock persistence
// ---------------------------------------------------------------
const mockReadPersisted = vi.fn();
const mockWritePersisted = vi.fn();
const mockClearPersisted = vi.fn();

vi.mock('../persistence', () => ({
  readPersisted: (...args: unknown[]) => mockReadPersisted(...args),
  writePersisted: (...args: unknown[]) => mockWritePersisted(...args),
  clearPersisted: (...args: unknown[]) => mockClearPersisted(...args),
}));

// ---------------------------------------------------------------
// TestBroadcastChannel — cross-instance message delivery
// ---------------------------------------------------------------
interface ChannelRecord {
  name: string;
  posts: unknown[];
  listeners: Set<(event: { data: unknown }) => void>;
  closed: boolean;
  senderId: string;
}

class TestBroadcastChannel {
  static instances: ChannelRecord[] = [];
  static senderCounter = 0;

  static reset(): void {
    TestBroadcastChannel.instances.length = 0;
    TestBroadcastChannel.senderCounter = 0;
  }

  private declare index: number;

  postMessage(msg: unknown): void {
    const self = TestBroadcastChannel.instances[this.index];
    self.posts.push(msg);
    for (const other of TestBroadcastChannel.instances) {
      if (other !== self && other.name === self.name) {
        for (const listener of other.listeners) {
          listener({ data: msg });
        }
      }
    }
  }

  addEventListener(
    _type: 'message',
    listener: (event: { data: unknown }) => void,
  ): void {
    TestBroadcastChannel.instances[this.index].listeners.add(listener);
  }

  removeEventListener(
    _type: 'message',
    listener: (event: { data: unknown }) => void,
  ): void {
    TestBroadcastChannel.instances[this.index].listeners.delete(listener);
  }

  close(): void {
    TestBroadcastChannel.instances[this.index].closed = true;
  }

  constructor(name: string) {
    TestBroadcastChannel.senderCounter++;
    const record: ChannelRecord = {
      name,
      posts: [],
      listeners: new Set(),
      closed: false,
      senderId: `test-bc-${TestBroadcastChannel.senderCounter}`,
    };
    TestBroadcastChannel.instances.push(record);
    this.index = TestBroadcastChannel.instances.length - 1;
  }
}

import {
  _setBroadcastChannelCtorForTest,
  _resetCoalesceForTest,
  _setSenderIdForTest,
} from '../broadcast';

// ---------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------
function makeTab(partial: Partial<Tab> = {}): Tab {
  return {
    id: 'tab-1',
    kind: 'route-resolved' as const,
    appName: 'sellium',
    tabSlug: 'leads',
    componentKey: 'BravikLeadsPage',
    label: 'Leads',
    pinned: false,
    openedAt: 1000,
    lastAccessedAt: 1000,
    membershipVersion: { counter: 1, actorId: 'test-actor' },
    ...partial,
  };
}

function makeConfig(overrides?: Partial<TabsConfig>): TabsConfig {
  return {
    storageKey: 'test:tabs',
    broadcastChannel: 'test-channel',
    pinnedSeed: [],
    cap: { max: 25, exemptPinned: true },
    recentLimit: 10,
    overflowTriggerTabs: 8,
    catalog: () => ({ apps: [] }),
    routeFixed: [],
    ...overrides,
  };
}

function stubNoShape() {
  mockReadPersisted.mockReturnValue({ shape: null, evictionReason: 'absent' });
}

function stubShape(shape: Partial<TabsPersistedShape> = {}) {
  mockReadPersisted.mockReturnValue({
    shape: {
      schemaVersion: 'v2' as const,
      tabs: [],
      activeTabId: null,
      tombstones: [],
      lastSeenByActor: {},
      localLamport: 1,
      ...shape,
    } as TabsPersistedShape,
    evictionReason: null,
  });
}

/** Component that captures the latest context on every render. */
function TabsConsumer({
  onRender,
}: {
  onRender: (ctx: TabsContextValue) => void;
}) {
  const ctx = useTabs();
  useEffect(() => {
    onRender(ctx);
  });
  return null;
}

/** Render TabsProvider and get a ref to the latest context. */
async function renderAndSettle(
  config: TabsConfig,
  senderId: string,
): Promise<{ ctxRef: { current: TabsContextValue }; unmount: () => void }> {
  _setSenderIdForTest(senderId);
  const captureRef: { current: TabsContextValue | null } = { current: null };
  const ConsumerWrapper = () =>
    React.createElement(TabsConsumer, {
      onRender: (c: TabsContextValue) => {
        captureRef.current = c;
      },
    });
  const { unmount } = render(
    React.createElement(
      TabsProvider,
      { config, children: React.createElement(ConsumerWrapper) } as TabsProviderProps,
    ),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  if (!captureRef.current) throw new Error('Context not captured');
  return { ctxRef: captureRef as { current: TabsContextValue }, unmount };
}

/** Count all posts across all non-closed TestBroadcastChannel instances. */
function allPosts(): unknown[] {
  return TestBroadcastChannel.instances.flatMap((i) => i.posts);
}

// ---------------------------------------------------------------
// Tests
// ---------------------------------------------------------------
describe('TabsProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TestBroadcastChannel.reset();
    _resetCoalesceForTest();
    _setBroadcastChannelCtorForTest(TestBroadcastChannel);
    stubNoShape();
  });

  afterEach(() => {
    _setBroadcastChannelCtorForTest(null);
  });

  // -----------------------------------------------------------
  // Test 1: Publish after local OPEN — NO publish on hydration
  // -----------------------------------------------------------
  it('publishes exactly one envelope after a local OPEN', async () => {
    const { ctxRef } = await renderAndSettle(makeConfig(), 'sender-A');

    // No posts from hydration (skipPublishCountRef guard)
    expect(allPosts()).toHaveLength(0);

    // Dispatch OPEN
    await act(async () => {
      ctxRef.current.openTabOrFocus({
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'leads',
        componentKey: 'BravikLeadsPage',
        label: 'Leads',
        pinned: false,
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    const posts = allPosts();
    expect(posts).toHaveLength(1);
    const env = posts[0] as { sender: string; payload: TabsPersistedShape };
    expect(env.sender).toBe('sender-A');
    expect(env.payload.schemaVersion).toBe('v2');
    expect(env.payload.tabs).toHaveLength(1);
    expect(env.payload.tabs[0].appName).toBe('sellium');
    expect(env.payload.tombstones).toBeDefined();
    expect(env.payload.lastSeenByActor).toBeDefined();
  });

  // -----------------------------------------------------------
  // Test 2: Consumer receives envelope and applies merge
  // -----------------------------------------------------------
  it('consumer receives envelope and applies merge', async () => {
    // Render B first so it can receive A's broadcasts
    const { ctxRef: refB } = await renderAndSettle(
      makeConfig({ storageKey: 'test:tabs-B' }),
      'sender-B',
    );

    // Render A, have it open a tab (B is already listening)
    const { ctxRef: refA } = await renderAndSettle(
      makeConfig({ storageKey: 'test:tabs-A' }),
      'sender-A',
    );
    await act(async () => {
      refA.current.openTabOrFocus({
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'leads',
        componentKey: 'BravikLeadsPage',
        label: 'Leads',
        pinned: false,
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    // B should have received A's broadcast and applied it
    expect(refB.current.state.tabs).toHaveLength(1);
    expect(refB.current.state.tabs[0].appName).toBe('sellium');
    expect(refB.current.state.tabs[0].tabSlug).toBe('leads');
    expect(refB.current.state.localLamport).toBeGreaterThan(1);
  });

  // -----------------------------------------------------------
  // Test 3: Consumer does NOT publish back after apply
  // -----------------------------------------------------------
  it('does NOT publish back after applying a remote REPLACE_ALL', async () => {
    const { ctxRef: refB } = await renderAndSettle(
      makeConfig({ storageKey: 'test:tabs-B' }),
      'sender-B',
    );

    const { ctxRef: refA } = await renderAndSettle(
      makeConfig({ storageKey: 'test:tabs-A' }),
      'sender-A',
    );
    await act(async () => {
      refA.current.openTabOrFocus({
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'leads',
        componentKey: 'BravikLeadsPage',
        label: 'Leads',
        pinned: false,
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(refB.current.state.tabs).toHaveLength(1);

    // Clean posts created up to this point and check no sender-B posts
    const bPosts = allPosts().filter(
      (p) => (p as { sender: string }).sender === 'sender-B',
    );
    expect(bPosts).toHaveLength(0);
  });

  // -----------------------------------------------------------
  // Test 4: Carry-merged-state on next local action
  // -----------------------------------------------------------
  it('publishes merged state on next local action after remote apply', async () => {
    const { ctxRef: refB } = await renderAndSettle(
      makeConfig({ storageKey: 'test:tabs-B' }),
      'sender-B',
    );

    const { ctxRef: refA } = await renderAndSettle(
      makeConfig({ storageKey: 'test:tabs-A' }),
      'sender-A',
    );
    await act(async () => {
      refA.current.openTabOrFocus({
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'leads',
        componentKey: 'BravikLeadsPage',
        label: 'Leads',
        pinned: false,
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(refB.current.state.tabs).toHaveLength(1);
    TestBroadcastChannel.instances.forEach((i) => (i.posts.length = 0));

    // B opens its own tab — should publish merged state
    await act(async () => {
      refB.current.openTabOrFocus({
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'orders',
        componentKey: 'BravikOrdersPage',
        label: 'Orders',
        pinned: false,
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    const bPublish = allPosts().find(
      (p) => (p as { sender: string }).sender === 'sender-B',
    );
    expect(bPublish).toBeDefined();
    const payload = (bPublish as { sender: string; payload: TabsPersistedShape })
      .payload;
    expect(payload.tabs).toHaveLength(2);
    const slugs = payload.tabs.map((t) => t.tabSlug).sort();
    expect(slugs).toEqual(['leads', 'orders']);
    expect(payload.tombstones).toBeDefined();
    expect(payload.lastSeenByActor).toBeDefined();
    expect(payload.localLamport).toBeGreaterThan(1);
  });

  // -----------------------------------------------------------
  // Test 5: Per-actor stale drop at listener level
  // -----------------------------------------------------------
  it('drops stale messages from same actor at the listener level', async () => {
    const { ctxRef: refB } = await renderAndSettle(
      makeConfig({ storageKey: 'test:tabs-B' }),
      'sender-B',
    );

    const { ctxRef: refA } = await renderAndSettle(
      makeConfig({ storageKey: 'test:tabs-A' }),
      'sender-A',
    );
    await act(async () => {
      refA.current.openTabOrFocus({
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'leads',
        componentKey: 'BravikLeadsPage',
        label: 'Leads',
        pinned: false,
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(refB.current.state.tabs).toHaveLength(1);
    const bLastSeen = refB.current.state.lastSeenByActor['sender-A'];
    expect(bLastSeen).toBeGreaterThanOrEqual(2);

    // Manually post a stale message to B's listener channel
    const stalePayload: TabsPersistedShape = {
      schemaVersion: 'v2',
      tabs: [],
      activeTabId: null,
      tombstones: [],
      lastSeenByActor: { 'sender-A': 2 },
      localLamport: 1, // lower than what B already has for sender-A
    };

    for (const inst of TestBroadcastChannel.instances) {
      if (inst.name === 'test-channel' && !inst.closed) {
        const envelope = { sender: 'sender-A', payload: stalePayload };
        for (const listener of inst.listeners) {
          listener({ data: envelope });
        }
      }
    }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // B's state should be UNCHANGED (stale message was dropped)
    expect(refB.current.state.tabs).toHaveLength(1);
  });

  // -----------------------------------------------------------
  // Test 6: Hydration guard — no broadcast during hydration
  // -----------------------------------------------------------
  it('does NOT publish during hydration with persisted shape', async () => {
    stubShape({
      tabs: [makeTab({ id: 'stored-tab', appName: 'sellium', tabSlug: 'stored' })],
      activeTabId: 'stored-tab',
      localLamport: 3,
      lastSeenByActor: { 'sender-A': 2 },
    });

    await renderAndSettle(makeConfig(), 'sender-C');

    // After hydration with a persisted shape, no broadcast should fire
    expect(allPosts()).toHaveLength(0);
  });

  // -----------------------------------------------------------
  // TRIANGULATE: Hydration-echo guard + subsequent publish
  // -----------------------------------------------------------
  it('TRIANGULATE: hydration guard blocks publish, local action resumes it', async () => {
    stubShape({
      tabs: [makeTab({ id: 'stored-1', appName: 'sellium', tabSlug: 'stored' })],
      localLamport: 5,
      lastSeenByActor: { 'sender-X': 3 },
    });

    const { ctxRef: ref } = await renderAndSettle(makeConfig(), 'sender-h');
    expect(allPosts()).toHaveLength(0);

    // Local action should publish
    await act(async () => {
      ref.current.openTabOrFocus({
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'new-tab',
        componentKey: 'NewPage',
        label: 'New',
        pinned: false,
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    const posts = allPosts();
    expect(posts.length).toBeGreaterThanOrEqual(1);
    const env = posts[posts.length - 1] as { sender: string; payload: TabsPersistedShape };
    expect(env.sender).toBe('sender-h');
    expect(env.payload.tabs).toHaveLength(2);
  });

  // -----------------------------------------------------------
  // TRIANGULATE: Per-actor stale replay with exact match
  // -----------------------------------------------------------
  it('TRIANGULATE: stale replay with same localLamport is dropped', async () => {
    const { ctxRef: refB } = await renderAndSettle(
      makeConfig({ storageKey: 'test:tabs-B' }),
      'sender-B',
    );

    const { ctxRef: refA } = await renderAndSettle(
      makeConfig({ storageKey: 'test:tabs-A' }),
      'sender-A',
    );
    await act(async () => {
      refA.current.openTabOrFocus({
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'leads',
        componentKey: 'BravikLeadsPage',
        label: 'Leads',
        pinned: false,
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    const bLastSeen = refB.current.state.lastSeenByActor['sender-A'];
    expect(bLastSeen).toBeGreaterThanOrEqual(2);

    // Replay same message (same localLamport)
    const replayPayload: TabsPersistedShape = {
      schemaVersion: 'v2',
      tabs: [makeTab({ id: 'evil-tab', appName: 'evil', tabSlug: 'evil' })],
      activeTabId: 'evil-tab',
      tombstones: [],
      lastSeenByActor: { 'sender-A': bLastSeen },
      localLamport: bLastSeen,
    };

    for (const inst of TestBroadcastChannel.instances) {
      if (inst.name === 'test-channel' && !inst.closed) {
        for (const listener of inst.listeners) {
          listener({ data: { sender: 'sender-A', payload: replayPayload } });
        }
      }
    }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // Evil tab must NOT appear
    expect(refB.current.state.tabs).toHaveLength(1);
    expect(refB.current.state.tabs[0].tabSlug).toBe('leads');
  });

  // -----------------------------------------------------------
  // TRIANGULATE: Carry-merged-state with tombstones + v2 shape
  // -----------------------------------------------------------
  it('TRIANGULATE: carry-merged-state includes full v2 shape', async () => {
    const { ctxRef: refB } = await renderAndSettle(
      makeConfig({ storageKey: 'test:tabs-B' }),
      'sender-B',
    );

    const { ctxRef: refA } = await renderAndSettle(
      makeConfig({ storageKey: 'test:tabs-A' }),
      'sender-A',
    );

    // A opens and closes a tab to create a tombstone
    await act(async () => {
      refA.current.openTabOrFocus({
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'temp',
        componentKey: 'TempPage',
        label: 'Temp',
        pinned: false,
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    const tempTab = refA.current.state.tabs.find((t: Tab) => t.tabSlug === 'temp');
    expect(tempTab).toBeDefined();

    await act(async () => {
      refA.current.closeTab(tempTab!.id);
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(refA.current.state.tombstones.length).toBeGreaterThanOrEqual(1);

    TestBroadcastChannel.instances.forEach((i) => (i.posts.length = 0));
    await act(async () => {
      refB.current.openTabOrFocus({
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'orders',
        componentKey: 'BravikOrdersPage',
        label: 'Orders',
        pinned: false,
      });
      await new Promise((r) => setTimeout(r, 20));
    });

    const bPublish = allPosts().find(
      (p) => (p as { sender: string }).sender === 'sender-B',
    );
    expect(bPublish).toBeDefined();
    const payload = (bPublish as { sender: string; payload: TabsPersistedShape })
      .payload;
    expect(payload.schemaVersion).toBe('v2');
    expect(payload.tombstones).toBeDefined();
    expect(payload.lastSeenByActor).toBeDefined();
    expect(payload.localLamport).toBeGreaterThan(0);
    expect(payload.tabs.length).toBeGreaterThanOrEqual(1);
  });

      // -----------------------------------------------------------
      // TabsAutoTrack loop-prevention (stable dispatcher identity).
      // A TabsAutoTrack-like `useEffect([pathname, openTabOrFocus])`
      // must NOT re-fire on every state change. The dispatcher
      // identity is stable (keyed on `[baseDispatch]` only), so the
      // effect only re-fires when pathname actually changes.
      // -----------------------------------------------------------
      it('TabsAutoTrack loop-prevention: stable dispatcher across re-renders', async () => {
        // Counter mutated ONLY inside effects (allowed by the React
        // compiler's strict rules). We expose it via a getter pattern
        // so the host component is the sole owner of the mutation.
        let count = 0;
        const getCount = () => count;

        function AutoTrackLike({ pathname }: { pathname: string }) {
          const ctx = useTabs();
          const openRef = ctx.openTabOrFocus;
          useEffect(() => {
            count++;
            if (pathname !== '/' && pathname !== '/dashboard') {
              openRef({
                kind: 'route-resolved',
                appName: 'sellium',
                tabSlug: pathname.replace(/^\//, ''),
                componentKey: `${pathname}-Comp`,
                label: pathname,
                pinned: false,
              });
            }
          }, [pathname, openRef]);
          return null;
        }

        const AutoTrackHost = () => {
          const [pathname, setPathnameLocal] = React.useState('/sellium/leads');
          const [tick, setTick] = React.useState(0);
          return React.createElement(
            'div',
            null,
            React.createElement(AutoTrackLike, { pathname }),
            React.createElement(
              'button',
              {
                'data-testid': 'rerender',
                onClick: () => setTick((t) => t + 1),
              },
              `tick-${tick}`,
            ),
            React.createElement(
              'button',
              {
                'data-testid': 'changepath',
                onClick: () => setPathnameLocal('/sellium/orders'),
              },
              'change',
            ),
          );
        };

        const { getByTestId } = render(
          React.createElement(
            TabsProvider,
            { config: makeConfig() } as TabsProviderProps,
            React.createElement(AutoTrackHost),
          ),
        );

        // Settle hydration.
        await act(async () => {
          await new Promise((r) => setTimeout(r, 20));
        });

        // After settle: one effect call (initial mount).
        expect(getCount()).toBe(1);

        // Force N re-renders without changing pathname.
        for (let i = 0; i < 5; i++) {
          await act(async () => {
            getByTestId('rerender').click();
            await new Promise((r) => setTimeout(r, 5));
          });
        }

        // No additional effect runs — openRef identity is stable.
        expect(getCount()).toBe(1);

        // Change pathname — effect SHOULD re-fire exactly once.
        await act(async () => {
          getByTestId('changepath').click();
          await new Promise((r) => setTimeout(r, 20));
        });
        expect(getCount()).toBe(2);
      });
});
