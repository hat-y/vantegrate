
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  buildDispatchers,
  type DispatcherWrappers,
  type HydrateInput,
} from '../dispatchers';
import {
  pushToRing,
  _setRingForTest,
  _getRingSnapshotForTest,
} from '../reopenRing';
import { SENDER_ID } from '../broadcast';
import type { Tab, TabsAction, TabsConfig, TabsState } from '../types';

/* Stub for the persistence layer — we test through the dispatcher.            */
function memoryStorage(): { store: Map<string, string> } {
  return { store: new Map<string, string>() };
}
function installStub(store: { store: Map<string, string> }): void {
  const stub: Storage = {
    length: 0,
    clear() {
      store.store.clear();
    },
    getItem(key: string) {
      return store.store.has(key) ? (store.store.get(key) as string) : null;
    },
    key() {
      return null;
    },
    removeItem(key: string) {
      store.store.delete(key);
    },
    setItem(key: string, value: string) {
      store.store.set(key, value);
    },
  } as unknown as Storage;
  vi.stubGlobal('localStorage', stub);
}

// `readPersisted` / `writePersisted` are imported above via a path that
// doesn't expose `_setLocalStorageForTest`. Import them directly.

/* Test fixtures.                                                              */

function makeTab(partial: Partial<Tab> = {}): Tab {
  return {
    id: 'tab-1',
    kind: 'route-resolved',
    appName: 'sellium',
    tabSlug: 'leads',
    componentKey: 'BravikLeadsPage',
    label: 'Leads',
    pinned: false,
    openedAt: 1,
    lastAccessedAt: 1,
    membershipVersion: { counter: 1, actorId: 'test-actor' },
    ...partial,
  };
}

function makeConfig(over: Partial<TabsConfig> = {}): TabsConfig {
  return {
    pinnedSeed: [],
    cap: { max: 25, exemptPinned: true },
    recentLimit: 5,
    overflowTriggerTabs: 7,
    storageKey: 'vantegrate:tabs:v1',
    broadcastChannel: 'vantegrate:tabs:v1',
    catalog: () => ({ apps: [] }),
    routeFixed: [],
    ...over,
  };
}

function captureDispatcher(): {
  actions: TabsAction[];
  dispatcher: DispatcherWrappers;
} {
  const actions: TabsAction[] = [];
  const baseDispatch = (action: TabsAction): void => {
    actions.push(action);
  };
  const state: TabsState = {
    tabs: [],
    activeTabId: null,
    capModalPending: null,
    tombstones: [],
    lastSeenByActor: {},
    localLamport: 1,
  };
  const config = makeConfig();
  const dispatcher = buildDispatchers(state, config, baseDispatch);
  return { actions, dispatcher };
}

describe('dispatchers', () => {
  let store: { store: Map<string, string> };

  beforeEach(() => {
    _setRingForTest([]);
    store = memoryStorage();
    installStub(store);
  });

  describe('openTabOrFocus', () => {
    it('appends a new tab with a freshly minted id', () => {
      const { actions, dispatcher } = captureDispatcher();
      dispatcher.openTabOrFocus({
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'leads',
        componentKey: 'BravikLeadsPage',
        label: 'Leads',
        pinned: false,
      });
      expect(actions).toHaveLength(1);
      const open = actions[0];
      expect(open.type).toBe('OPEN');
      if (open.type === 'OPEN') {
        expect(open.tab.appName).toBe('sellium');
        expect(open.tab.tabSlug).toBe('leads');
        expect(typeof open.tab.id).toBe('string');
        expect(open.tab.id.length).toBeGreaterThan(8);
      }
    });

    it('reuses + touches + activates when the same (kind/appName/tabSlug/componentKey) tuple is already open', () => {
      // Build a reducer that simulates the state.
      const initialState: TabsState = {
        tabs: [
          makeTab({ id: 'existing' }),
        ],
        activeTabId: null,
        capModalPending: null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 1,
      };
      const actions: TabsAction[] = [];
      const config = makeConfig();
      const dispatcher = buildDispatchers(
        initialState,
        config,
        (a) => actions.push(a),
      );
      dispatcher.openTabOrFocus({
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'leads',
        componentKey: 'BravikLeadsPage',
        label: 'Leads',
        pinned: false,
      });
      // Should NOT have called OPEN — only TOUCH + ACTIVATE.
      expect(actions.find((a) => a.type === 'OPEN')).toBeUndefined();
      const touch = actions.find((a) => a.type === 'TOUCH');
      const activate = actions.find((a) => a.type === 'ACTIVATE');
      expect(touch).toBeTruthy();
      expect(activate).toBeTruthy();
    });

    it('rejects and parks a candidate via CAP_REJECTED when the cap is reached', () => {
      const initialState: TabsState = {
        tabs: Array.from({ length: 25 }, (_, i) =>
          makeTab({ id: `t${i}`, tabSlug: `slug-${i}`, componentKey: `K-${i}` }),
        ),
        activeTabId: 't0',
        capModalPending: null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 1,
      };
      const actions: TabsAction[] = [];
      const config = makeConfig({ cap: { max: 25, exemptPinned: false } });
      const dispatcher = buildDispatchers(initialState, config, (a) =>
        actions.push(a),
      );
      dispatcher.openTabOrFocus({
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'new',
        componentKey: 'NewK',
        label: 'New',
        pinned: false,
      });
      const rejected = actions.find((a) => a.type === 'CAP_REJECTED');
      expect(rejected).toBeTruthy();
      expect(actions.find((a) => a.type === 'OPEN')).toBeUndefined();
    });

    it('does NOT count pinned tabs toward the cap (exemptPinned=true)', () => {
      const initialState: TabsState = {
        tabs: [
          makeTab({ id: 'pinned-dashboard', pinned: true }),
          ...Array.from({ length: 24 }, (_, i) =>
            makeTab({ id: `t${i}`, tabSlug: `slug-${i}`, componentKey: `K-${i}` }),
          ),
        ],
        activeTabId: 'pinned-dashboard',
        capModalPending: null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 1,
      };
      const actions: TabsAction[] = [];
      const config = makeConfig({ cap: { max: 25, exemptPinned: true } });
      const dispatcher = buildDispatchers(initialState, config, (a) =>
        actions.push(a),
      );
      dispatcher.openTabOrFocus({
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'new2',
        componentKey: 'NewK2',
        label: 'New2',
        pinned: false,
      });
      // exemptPinned=true: only 24 non-pinned tabs (pinned-dashboard excluded),
      // so cap.max=25 is NOT reached. OPEN should be dispatched.
      const rejected = actions.find((a) => a.type === 'CAP_REJECTED');
      expect(rejected).toBeUndefined();
      const opened = actions.find((a) => a.type === 'OPEN');
      expect(opened).toBeTruthy();
    });

    // Slice 2b RED: openTabOrFocus for a new route dispatches OPEN with
    // a fresh membershipVersion (counter > 1 and actorId === SENDER_ID).
    it('openTabOrFocus for a new route dispatches OPEN with a fresh membershipVersion', () => {
      const initialState: TabsState = {
        tabs: [],
        activeTabId: null,
        capModalPending: null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 5,
      };
      const actions: TabsAction[] = [];
      const dispatcher = buildDispatchers(
        initialState,
        makeConfig(),
        (a) => actions.push(a),
      );
      dispatcher.openTabOrFocus({
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'leads',
        componentKey: 'BravikLeadsPage',
        label: 'Leads',
        pinned: false,
      });
      const openAction = actions.find((a) => a.type === 'OPEN');
      expect(openAction).toBeTruthy();
      if (openAction?.type === 'OPEN') {
        // membershipVersion counter must be > 5 (ticked from localLamport=5).
        expect(openAction.tab.membershipVersion.counter).toBeGreaterThan(5);
        // actorId must be the canonical SENDER_ID, not 'legacy'.
        expect(openAction.tab.membershipVersion.actorId).toBe(SENDER_ID);
      }
    });
  });

  describe('closeTab', () => {
    it('dispatches CLOSE and pushes to ring for a non-pinned tab', () => {
      const initialState: TabsState = {
        tabs: [makeTab({ id: 'a' }), makeTab({ id: 'b' })],
        activeTabId: 'a',
        capModalPending: null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 1,
      };
      const actions: TabsAction[] = [];
      const dispatcher = buildDispatchers(
        initialState,
        makeConfig(),
        (a) => actions.push(a),
      );
      _setRingForTest([]);
      dispatcher.closeTab('b');
      expect(actions.find((a) => a.type === 'CLOSE')).toBeTruthy();
      const ring = _getRingSnapshotForTest();
      expect(ring).toHaveLength(1);
      expect(ring[0].id).toBe('b');
    });

    it('is a no-op for a pinned tab', () => {
      const initialState: TabsState = {
        tabs: [makeTab({ id: 'pinned', pinned: true })],
        activeTabId: 'pinned',
        capModalPending: null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 1,
      };
      const actions: TabsAction[] = [];
      const dispatcher = buildDispatchers(
        initialState,
        makeConfig(),
        (a) => actions.push(a),
      );
      _setRingForTest([]);
      dispatcher.closeTab('pinned');
      expect(actions.find((a) => a.type === 'CLOSE')).toBeUndefined();
      expect(_getRingSnapshotForTest()).toHaveLength(0);
    });

    it('is a no-op for an unknown id', () => {
      const initialState: TabsState = {
        tabs: [makeTab({ id: 'a' })],
        activeTabId: 'a',
        capModalPending: null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 1,
      };
      const actions: TabsAction[] = [];
      const dispatcher = buildDispatchers(
        initialState,
        makeConfig(),
        (a) => actions.push(a),
      );
      dispatcher.closeTab('unknown');
      expect(actions.find((a) => a.type === 'CLOSE')).toBeUndefined();
    });

    // Slice 2b RED: closeTab constructs an explicit Tombstone with
    // closedVersion that strictly dominates the tab's membershipVersion.
    it('closeTab dispatches CLOSE with an explicit Tombstone whose closedVersion dominates the tab membershipVersion', () => {
      const tab = makeTab({
        id: 'a',
        membershipVersion: { counter: 5, actorId: 'other-actor' },
      });
      const initialState: TabsState = {
        tabs: [tab],
        activeTabId: 'a',
        capModalPending: null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 5,
      };
      const actions: TabsAction[] = [];
      const dispatcher = buildDispatchers(
        initialState,
        makeConfig(),
        (a) => actions.push(a),
      );
      _setRingForTest([]);
      dispatcher.closeTab('a');

      const closeAction = actions.find((a) => a.type === 'CLOSE');
      expect(closeAction).toBeTruthy();
      if (closeAction?.type === 'CLOSE') {
        expect(closeAction.tombstone).toBeDefined();
        expect(closeAction.tombstone!.closedVersion.counter).toBeGreaterThan(5);
        expect(closeAction.tombstone!.closedVersion.actorId).toBe(SENDER_ID);
        expect(closeAction.tombstone!.routeKey).toBe(
          'route-resolved|sellium|leads|BravikLeadsPage',
        );
        expect(typeof closeAction.tombstone!.closedAt).toBe('number');
      }
    });
  });

  describe('pinTab / unpinTab / activateTab', () => {
    function captureWithTabs(tabs: Tab[], config: TabsConfig = makeConfig()): {
      actions: TabsAction[];
      dispatcher: DispatcherWrappers;
    } {
      const actions: TabsAction[] = [];
      const dispatcher = buildDispatchers(
        {
          tabs,
          activeTabId: tabs[0]?.id ?? null,
          capModalPending: null,
          tombstones: [],
          lastSeenByActor: {},
          localLamport: 1,
        },
        config,
        (a) => actions.push(a),
      );
      return { actions, dispatcher };
    }

    it('pinTab dispatches PIN', () => {
      const { actions, dispatcher } = captureWithTabs([makeTab()]);
      dispatcher.pinTab(actions.length > 0 ? 'tab-1' : '');
      expect(actions.find((a) => a.type === 'PIN')).toBeTruthy();
    });

    it('unpinTab dispatches UNPIN', () => {
      const { actions, dispatcher } = captureWithTabs([makeTab({ pinned: true })]);
      dispatcher.unpinTab('tab-1');
      expect(actions.find((a) => a.type === 'UNPIN')).toBeTruthy();
    });

    it('activateTab dispatches TOUCH then ACTIVATE', () => {
      const { actions, dispatcher } = captureWithTabs([makeTab()]);
      dispatcher.activateTab('tab-1');
      const touchIdx = actions.findIndex((a) => a.type === 'TOUCH');
      const activateIdx = actions.findIndex((a) => a.type === 'ACTIVATE');
      expect(touchIdx).toBeGreaterThanOrEqual(0);
      expect(activateIdx).toBeGreaterThanOrEqual(0);
      expect(touchIdx).toBeLessThan(activateIdx);
    });
  });

  describe('moveTab', () => {
    function setupMoveTabs(tabs: Tab[] = [makeTab()]) {
      const actions: TabsAction[] = [];
      const dispatcher = buildDispatchers(
        {
          tabs,
          activeTabId: tabs[0]?.id ?? null,
          capModalPending: null,
          tombstones: [],
          lastSeenByActor: {},
          localLamport: 1,
        },
        makeConfig(),
        (a) => actions.push(a),
      );
      return { actions, dispatcher };
    }

    it('dispatches MOVE with the given id and toIndex', () => {
      const { actions, dispatcher } = setupMoveTabs();
      dispatcher.moveTab('tab-1', 2);
      expect(actions).toContainEqual({ type: 'MOVE', id: 'tab-1', toIndex: 2 });
    });
  });

  describe('openAppTabs', () => {
    function setupOpenApp(
      tabs: Tab[] = [],
      config: TabsConfig = makeConfig(),
    ) {
      const actions: TabsAction[] = [];
      const dispatcher = buildDispatchers(
        {
          tabs,
          activeTabId: tabs[0]?.id ?? null,
          capModalPending: null,
          tombstones: [],
          lastSeenByActor: {},
          localLamport: 1,
        },
        config,
        (a) => actions.push(a),
      );
      return { actions, dispatcher };
    }

    function appTabInput(overrides: Partial<{ tabSlug: string; label: string }> = {}) {
      return {
        kind: 'route-resolved' as const,
        appName: 'sellium',
        tabSlug: 'leads',
        componentKey: 'BravikLeadsPage',
        label: 'Leads',
        pinned: false,
        ...overrides,
      };
    }

    it('opens every input and stamps each with openedFrom=launcher', () => {
      const { actions, dispatcher } = setupOpenApp();
      const result = dispatcher.openAppTabs([
        appTabInput({ tabSlug: 'a' }),
        appTabInput({ tabSlug: 'b' }),
        appTabInput({ tabSlug: 'c' }),
      ]);
      expect(result).toEqual({ opened: 3, rejected: false });
      const opens = actions.filter((a) => a.type === 'OPEN') as Array<
        Extract<typeof actions[number], { type: 'OPEN' }>
      >;
      expect(opens).toHaveLength(3);
      for (const op of opens) {
        expect(op.tab.openedFrom).toBe('launcher');
      }
    });

    it('reuses existing tabs without dispatching OPEN for them', () => {
      const existing = makeTab({
        tabSlug: 'a',
        appName: 'sellium',
        componentKey: 'BravikLeadsPage',
      });
      const { actions, dispatcher } = setupOpenApp([existing]);
      const result = dispatcher.openAppTabs([
        appTabInput({ tabSlug: 'a' }),
        appTabInput({ tabSlug: 'b' }),
      ]);
      expect(result).toEqual({ opened: 2, rejected: false });
      // 'a' is reused → no new OPEN, just TOUCH + ACTIVATE.
      const opens = actions.filter((a) => a.type === 'OPEN');
      expect(opens).toHaveLength(1);
      expect((opens[0] as { tab: { tabSlug: string } }).tab.tabSlug).toBe('b');
    });

    it('rejects the whole batch via CAP_REJECTED when not enough room', () => {
      // Cap of 1, one tab already open → 0 room, 1 to open.
      const { actions, dispatcher } = setupOpenApp(
        [makeTab({ tabSlug: 'existing' })],
        makeConfig({ cap: { max: 1, exemptPinned: true } }),
      );
      const result = dispatcher.openAppTabs([appTabInput({ tabSlug: 'a' })]);
      expect(result).toEqual({ opened: 0, rejected: true });
      expect(actions.find((a) => a.type === 'CAP_REJECTED')).toBeDefined();
      expect(actions.find((a) => a.type === 'OPEN')).toBeUndefined();
    });

    it('returns { opened: 0, rejected: false } for an empty input', () => {
      const { actions, dispatcher } = setupOpenApp();
      const result = dispatcher.openAppTabs([]);
      expect(result).toEqual({ opened: 0, rejected: false });
      expect(actions).toHaveLength(0);
    });
  });

  describe('closeAppTabs', () => {
    function setupCloseAppTabs(tabs: Tab[]) {
      const actions: TabsAction[] = [];
      const dispatcher = buildDispatchers(
        {
          tabs,
          activeTabId: tabs[0]?.id ?? null,
          capModalPending: null,
          tombstones: [],
          lastSeenByActor: {},
          localLamport: 1,
        },
        makeConfig(),
        (a) => actions.push(a),
      );
      return { actions, dispatcher };
    }

    it('dispatches CLOSE with a tombstone for every non-pinned tab of the app', () => {
      const { actions, dispatcher } = setupCloseAppTabs([
        makeTab({ id: 'a-1', appName: 'sellium', tabSlug: 'leads' }),
        makeTab({ id: 'a-2', appName: 'sellium', tabSlug: 'orders' }),
        makeTab({ id: 'a-3', appName: 'core', tabSlug: 'dashboard' }),
      ]);
      const closed = dispatcher.closeAppTabs('sellium');
      expect(closed).toBe(2);
      const closes = actions.filter((a) => a.type === 'CLOSE');
      expect(closes).toHaveLength(2);
      const ids = (closes as Array<{ id: string }>).map((c) => c.id).sort();
      expect(ids).toEqual(['a-1', 'a-2']);
      for (const cl of closes) {
        expect((cl as { tombstone?: unknown }).tombstone).toBeDefined();
      }
    });

    it('skips pinned tabs', () => {
      const { actions, dispatcher } = setupCloseAppTabs([
        makeTab({ id: 'p-1', pinned: true, appName: 'sellium', tabSlug: 'leads' }),
        makeTab({ id: 'p-2', pinned: true, appName: 'sellium', tabSlug: 'orders' }),
        makeTab({ id: 'np-1', appName: 'sellium', tabSlug: 'chat' }),
      ]);
      const closed = dispatcher.closeAppTabs('sellium');
      expect(closed).toBe(1);
      const closes = actions.filter((a) => a.type === 'CLOSE');
      expect((closes[0] as { id: string }).id).toBe('np-1');
    });

    it('returns 0 when no tabs match the app', () => {
      const { actions, dispatcher } = setupCloseAppTabs([
        makeTab({ id: 'a-1', appName: 'sellium' }),
      ]);
      const closed = dispatcher.closeAppTabs('core');
      expect(closed).toBe(0);
      expect(actions.filter((a) => a.type === 'CLOSE')).toHaveLength(0);
    });
  });

  describe('reopenLastClosed', () => {
    it('reopens the last closed tab (pushed earlier) as a non-pinned entry', () => {
      pushToRing(
        makeTab({
          id: 'closed',
          kind: 'route-resolved',
          appName: 'sellium',
          tabSlug: 'leads',
          componentKey: 'BravikLeadsPage',
          label: 'Leads',
          pinned: false,
        }),
      );
      const actions: TabsAction[] = [];
      const dispatcher = buildDispatchers(
        {
          tabs: [],
          activeTabId: null,
          capModalPending: null,
          tombstones: [],
          lastSeenByActor: {},
          localLamport: 1,
        },
        makeConfig(),
        (a) => actions.push(a),
      );
      dispatcher.reopenLastClosed();
      expect(actions.find((a) => a.type === 'OPEN')).toBeTruthy();
      if (actions[0]?.type === 'OPEN') {
        // The reopened tab is always non-pinned (the ring retains the
        // original `pinned` flag, but we explicitly re-set it to false).
        expect(actions[0].tab.pinned).toBe(false);
      }
    });

    it('is a no-op when the ring is empty', () => {
      _setRingForTest([]);
      const actions: TabsAction[] = [];
      const dispatcher = buildDispatchers(
        {
          tabs: [],
          activeTabId: null,
          capModalPending: null,
          tombstones: [],
          lastSeenByActor: {},
          localLamport: 1,
        },
        makeConfig(),
        (a) => actions.push(a),
      );
      dispatcher.reopenLastClosed();
      expect(actions).toHaveLength(0);
    });

    // Slice 2b RED: reopenLastClosed preserves the ring entry's id,
    // openedAt, and label — dispatches OPEN directly (not via openTabOrFocus
    // which would mint a new id).
    it('reopenLastClosed preserves ring entry id + openedAt + label and dispatches OPEN with fresh membershipVersion', () => {
      const ringEntry = makeTab({
        id: 'original-id',
        openedAt: 250,
        label: 'Original Label',
        kind: 'route-resolved',
        appName: 'sellium',
        tabSlug: 'leads',
        componentKey: 'BravikLeadsPage',
        pinned: true, // was pinned, but reopens as non-pinned
      });
      pushToRing(ringEntry);

      const initialState: TabsState = {
        tabs: [],
        activeTabId: null,
        capModalPending: null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 3,
      };
      const actions: TabsAction[] = [];
      const dispatcher = buildDispatchers(
        initialState,
        makeConfig(),
        (a) => actions.push(a),
      );
      dispatcher.reopenLastClosed();

      const openAction = actions.find((a) => a.type === 'OPEN');
      expect(openAction).toBeTruthy();
      if (openAction?.type === 'OPEN') {
        // Must preserve original id — NOT a new UUID.
        expect(openAction.tab.id).toBe('original-id');
        // Must preserve original openedAt — NOT Date.now().
        expect(openAction.tab.openedAt).toBe(250);
        // Must preserve original label.
        expect(openAction.tab.label).toBe('Original Label');
        // Reopened tab is always non-pinned.
        expect(openAction.tab.pinned).toBe(false);
        // Must have fresh membershipVersion (ticked from localLamport=3 → 4).
        expect(openAction.tab.membershipVersion.counter).toBeGreaterThan(3);
        expect(openAction.tab.membershipVersion.actorId).toBe(SENDER_ID);
      }
    });

    // Slice 2b TRIANGULATE: same-route reopen collapse — when reopenLastClosed
    // dispatches OPEN for a route that is already open, the reducer's reuse
    // branch collapses (no duplicate bar entry). We verify by checking the
    // dispatcher dispatches OPEN directly (the reducer handles collapse).
    it('reopenLastClosed dispatches OPEN directly even when same-route tab exists (collapse is reducer responsibility)', () => {
      const ringEntry = makeTab({
        id: 'closed-tab',
        openedAt: 200,
        label: 'Leads',
      });
      pushToRing(ringEntry);

      // State has a tab with the same route already open.
      const existingTab = makeTab({
        id: 'already-open',
        openedAt: 100,
      });
      const initialState: TabsState = {
        tabs: [existingTab],
        activeTabId: 'already-open',
        capModalPending: null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 3,
      };
      const actions: TabsAction[] = [];
      const dispatcher = buildDispatchers(
        initialState,
        makeConfig(),
        (a) => actions.push(a),
      );
      dispatcher.reopenLastClosed();

      // Must dispatch OPEN directly (not TOUCH+ACTIVATE).
      const openAction = actions.find((a) => a.type === 'OPEN');
      expect(openAction).toBeTruthy();
      // No TOUCH should be dispatched (this is bypassing openTabOrFocus).
      expect(actions.find((a) => a.type === 'TOUCH')).toBeUndefined();
    });
  });

  describe('clear', () => {
    it('wipes localStorage and dispatches CLEAR', () => {
      // Pre-fill storage so we can verify it gets cleared.
      store.store.set(
        'vantegrate:tabs:v1',
        JSON.stringify({ schemaVersion: 'v1', tabs: [], activeTabId: null }),
      );
      const actions: TabsAction[] = [];
      pushToRing(makeTab({ id: 'on-ring' }));
      const dispatcher = buildDispatchers(
        {
          tabs: [makeTab()],
          activeTabId: 'tab-1',
          capModalPending: null,
          tombstones: [],
          lastSeenByActor: {},
          localLamport: 1,
        },
        makeConfig({ storageKey: 'vantegrate:tabs:v1' }),
        (a) => actions.push(a),
      );
      dispatcher.clear();
      expect(actions.find((a) => a.type === 'CLEAR')).toBeTruthy();
      // localStorage key was removed.
      expect(store.store.has('vantegrate:tabs:v1')).toBe(false);
      // Reopen ring was cleared.
      expect(_getRingSnapshotForTest()).toHaveLength(0);
    });

    // Slice 2b TRIANGULATE: clear() clears the reopen ring AND dispatches
    // CLEAR which the reducer handles by resetting tombstones to empty.
    // The dispatcher dispatches CLEAR; we verify the action is present.
    it('clear() dispatches CLEAR (which empties tombstones via reducer)', () => {
      const initialState: TabsState = {
        tabs: [makeTab({ id: 'a' }), makeTab({ id: 'b' })],
        activeTabId: 'a',
        capModalPending: null,
        tombstones: [
          {
            routeKey: 'route-resolved|sellium|old|OldK',
            closedAt: 100,
            closedVersion: { counter: 7, actorId: SENDER_ID },
          },
        ],
        lastSeenByActor: { [SENDER_ID]: 7 },
        localLamport: 8,
      };
      const actions: TabsAction[] = [];
      const dispatcher = buildDispatchers(
        initialState,
        makeConfig(),
        (a) => actions.push(a),
      );
      dispatcher.clear();

      // clear() dispatches CLEAR.
      expect(actions.find((a) => a.type === 'CLEAR')).toBeTruthy();
      // ring is cleared.
      expect(_getRingSnapshotForTest()).toHaveLength(0);
    });
  });

  describe('hydrate', () => {
    it('hydrate from-storage with a shape dispatches REPLACE_ALL', () => {
      const actions: TabsAction[] = [];
      const shape: TabsState = {
        tabs: [makeTab()],
        activeTabId: 'tab-1',
        capModalPending: null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 1,
      };
      const dispatcher = buildDispatchers(
        {
          tabs: [],
          activeTabId: null,
          capModalPending: null,
          tombstones: [],
          lastSeenByActor: {},
          localLamport: 1,
        },
        makeConfig({ pinnedSeed: [makeTab({ id: 'seed' })] }),
        (a) => actions.push(a),
      );
      const input: HydrateInput = { kind: 'from-storage', shape };
      dispatcher.hydrate(input);
      expect(actions.find((a) => a.type === 'REPLACE_ALL')).toBeTruthy();
    });

    it('hydrate from-storage with null shape falls back to pinnedSeed SEED', () => {
      const actions: TabsAction[] = [];
      const dispatcher = buildDispatchers(
        {
          tabs: [],
          activeTabId: null,
          capModalPending: null,
          tombstones: [],
          lastSeenByActor: {},
          localLamport: 1,
        },
        makeConfig({ pinnedSeed: [makeTab({ id: 'seed-1' })] }),
        (a) => actions.push(a),
      );
      dispatcher.hydrate({ kind: 'from-storage', shape: null });
      const seeded = actions.find((a) => a.type === 'SEED');
      expect(seeded).toBeTruthy();
      if (seeded?.type === 'SEED') {
        expect(seeded.tabs.map((t) => t.id)).toContain('seed-1');
      }
    });

    it('hydrate explicit seed dispatches SEED', () => {
      const actions: TabsAction[] = [];
      const dispatcher = buildDispatchers(
        {
          tabs: [],
          activeTabId: null,
          capModalPending: null,
          tombstones: [],
          lastSeenByActor: {},
          localLamport: 1,
        },
        makeConfig({ pinnedSeed: [makeTab({ id: 'seed-x' })] }),
        (a) => actions.push(a),
      );
      dispatcher.hydrate({ kind: 'seed' });
      const seeded = actions.find((a) => a.type === 'SEED');
      expect(seeded).toBeTruthy();
      if (seeded?.type === 'SEED') {
        expect(seeded.tabs[0].id).toBe('seed-x');
      }
    });
  });
});
