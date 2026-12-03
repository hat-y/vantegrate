import { describe, it, expect, vi } from 'vitest';
import { reducer } from '../reducer';
import {
  INITIAL_TABS_STATE,
  type Tab,
  type TabsState,
  type LamportVersion,
  type Tombstone,
} from '../types';

// ---- helpers ----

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

function makeLamport(counter: number, actorId: string): LamportVersion {
  return { counter, actorId };
}

function setUp(tabs: Tab[] = [], activeTabId: string | null = null): TabsState {
  return {
    tabs,
    activeTabId,
    capModalPending: null,
    tombstones: [],
    lastSeenByActor: {},
    localLamport: 1,
  };
}

/** Deterministic route key matching reducer's routeKey export. */
function routeKey(
  t: Pick<Tab, 'kind' | 'appName' | 'tabSlug' | 'componentKey'>,
): string {
  return `${t.kind}|${t.appName}|${t.tabSlug}|${t.componentKey}`;
}

// Reusable actor ids for cross-actor Lamport scenarios
const ACTOR_A = 'actor-A';
const ACTOR_B = 'actor-B';

// ---- reducer tests ----

describe('reducer', () => {
  // ---------------------------------------------------------------
  // OPEN
  // ---------------------------------------------------------------
  describe('OPEN', () => {
    it('appends a new tab, activates it, and bumps membershipVersion + localLamport', () => {
      const t1 = makeTab({
        id: 'a',
        tabSlug: 'leads',
        lastAccessedAt: 100,
        membershipVersion: makeLamport(1, 'legacy'),
      });
      const result = reducer(setUp(), { type: 'OPEN', tab: t1 });
      expect(result.tabs).toHaveLength(1);
      expect(result.tabs[0].id).toBe('a');
      expect(result.tabs[0].lastAccessedAt).toBe(100);
      // membershipVersion bumped by reducer
      expect(result.tabs[0].membershipVersion.counter).toBeGreaterThan(1);
      expect(result.tabs[0].membershipVersion.actorId).toBeTruthy();
      expect(result.activeTabId).toBe('a');
      expect(result.capModalPending).toBeNull();
      // localLamport ticked
      expect(result.localLamport).toBeGreaterThan(1);
    });

    it('reuses an existing tab with the same route tuple and bumps membershipVersion', () => {
      const t1 = makeTab({
        id: 'a',
        tabSlug: 'leads',
        lastAccessedAt: 100,
        membershipVersion: makeLamport(5, ACTOR_A),
      });
      const t2 = makeTab({
        id: 'b',
        tabSlug: 'leads',
        lastAccessedAt: 200,
        membershipVersion: makeLamport(3, ACTOR_B),
      });
      const after = reducer(
        { ...setUp([t1], 'a'), localLamport: 5 },
        { type: 'OPEN', tab: t2 },
      );
      expect(after.tabs).toHaveLength(1);
      // lastAccessedAt updated from incoming
      expect(after.tabs[0].lastAccessedAt).toBe(200);
      // id preserved (local wins)
      expect(after.tabs[0].id).toBe('a');
      // membershipVersion bumped to new localLamport + actor
      expect(after.tabs[0].membershipVersion.counter).toBeGreaterThan(5);
      expect(after.tabs[0].membershipVersion.actorId).toBeTruthy();
      expect(after.activeTabId).toBe('a');
    });

    it('does NOT reuse when componentKey differs', () => {
      const t1 = makeTab({ id: 'a', tabSlug: 'leads', componentKey: 'X' });
      const t2 = makeTab({ id: 'b', tabSlug: 'leads', componentKey: 'Y' });
      const after = reducer(setUp([t1], 'a'), { type: 'OPEN', tab: t2 });
      expect(after.tabs).toHaveLength(2);
    });

    it('does NOT reuse across kind (route-fixed vs route-resolved)', () => {
      const t1 = makeTab({ id: 'a', kind: 'route-fixed', tabSlug: 'dash' });
      const t2 = makeTab({ id: 'b', kind: 'route-resolved', tabSlug: 'dash' });
      const after = reducer(setUp([t1], 'a'), { type: 'OPEN', tab: t2 });
      expect(after.tabs).toHaveLength(2);
    });

    it('clears any pending cap modal on successful OPEN', () => {
      const t1 = makeTab({ id: 'a' });
      const pending = makeTab({ id: 'p' });
      const state: TabsState = {
        tabs: [t1],
        activeTabId: 'a',
        capModalPending: pending,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 1,
      };
      const after = reducer(state, {
        type: 'OPEN',
        tab: makeTab({ id: 'b', tabSlug: 'comparator' }),
      });
      expect(after.capModalPending).toBeNull();
    });
  });

  // ---------------------------------------------------------------
  // CLOSE
  // ---------------------------------------------------------------
  describe('CLOSE', () => {
    it('removes a non-active, non-pinned tab', () => {
      const a = makeTab({ id: 'a' });
      const b = makeTab({ id: 'b' });
      const after = reducer(setUp([a, b], 'a'), { type: 'CLOSE', id: 'b' });
      expect(after.tabs.map((t) => t.id)).toEqual(['a']);
      expect(after.activeTabId).toBe('a');
    });

    it('CLOSE of pinned tab is a no-op', () => {
      const a = makeTab({ id: 'a', pinned: true });
      const after = reducer(setUp([a], 'a'), { type: 'CLOSE', id: 'a' });
      expect(after.tabs).toHaveLength(1);
      expect(after.activeTabId).toBe('a');
    });

    it('CLOSE of active tab activates the right neighbor first', () => {
      const a = makeTab({ id: 'a' });
      const b = makeTab({ id: 'b' });
      const c = makeTab({ id: 'c' });
      const after = reducer(setUp([a, b, c], 'b'), { type: 'CLOSE', id: 'b' });
      expect(after.tabs.map((t) => t.id)).toEqual(['a', 'c']);
      expect(after.activeTabId).toBe('c');
    });

    it('CLOSE of last active tab falls back to left neighbor', () => {
      const a = makeTab({ id: 'a' });
      const b = makeTab({ id: 'b' });
      const c = makeTab({ id: 'c' });
      const after = reducer(setUp([a, b, c], 'c'), { type: 'CLOSE', id: 'c' });
      expect(after.tabs.map((t) => t.id)).toEqual(['a', 'b']);
      expect(after.activeTabId).toBe('b');
    });

    it('CLOSE of the only tab sets activeTabId to null', () => {
      const a = makeTab({ id: 'a' });
      const after = reducer(setUp([a], 'a'), { type: 'CLOSE', id: 'a' });
      expect(after.tabs).toHaveLength(0);
      expect(after.activeTabId).toBeNull();
    });

    it('CLOSE of an unknown id is a no-op', () => {
      const a = makeTab({ id: 'a' });
      const after = reducer(setUp([a], 'a'), { type: 'CLOSE', id: 'unknown' });
      expect(after).toEqual(setUp([a], 'a'));
    });

    // T-2a.4: CLOSE tombstone tests
    it('pushes a tombstone onto state.tombstones when closing a tab', () => {
      const a = makeTab({
        id: 'a',
        tabSlug: 'leads',
        membershipVersion: makeLamport(3, ACTOR_A),
      });
      const state: TabsState = {
        tabs: [a],
        activeTabId: 'a',
        capModalPending: null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 5,
      };
      const after = reducer(state, {
        type: 'CLOSE',
        id: 'a',
        tombstone: {
          routeKey: routeKey(a),
          closedAt: 1000,
          closedVersion: makeLamport(6, ACTOR_A),
        },
      });
      expect(after.tombstones).toHaveLength(1);
      expect(after.tombstones[0].routeKey).toBe(routeKey(a));
      expect(after.tombstones[0].closedVersion.counter).toBe(6);
      expect(after.tombstones[0].closedVersion.actorId).toBe(ACTOR_A);
    });

    it('synthesizes a tombstone when CLOSE has no explicit tombstone (bisect-safety)', () => {
      const a = makeTab({
        id: 'a',
        tabSlug: 'leads',
        membershipVersion: makeLamport(3, ACTOR_A),
      });
      const state: TabsState = {
        tabs: [a],
        activeTabId: 'a',
        capModalPending: null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 5,
      };
      const after = reducer(state, { type: 'CLOSE', id: 'a' });
      expect(after.tombstones).toHaveLength(1);
      expect(after.tombstones[0].routeKey).toBe(routeKey(a));
      // Synthesized tombstone uses state.localLamport + 1 and 'legacy-dispatcher'
      expect(after.tombstones[0].closedVersion.counter).toBeGreaterThan(5);
      expect(after.tombstones[0].closedVersion.actorId).toBe('legacy-dispatcher');
    });

    // T-2a.6: TRIANGULATE — CLOSE with explicit tombstone uses it as-is
    it('preserves explicit tombstone fields when provided (does not overwrite)', () => {
      const a = makeTab({
        id: 'a',
        tabSlug: 'leads',
        membershipVersion: makeLamport(3, ACTOR_A),
      });
      const explicitTb: Tombstone = {
        routeKey: routeKey(a),
        closedAt: 9999,
        closedVersion: makeLamport(100, 'explicit-actor'),
      };
      const state: TabsState = {
        tabs: [a],
        activeTabId: 'a',
        capModalPending: null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 5,
      };
      const after = reducer(state, {
        type: 'CLOSE',
        id: 'a',
        tombstone: explicitTb,
      });
      expect(after.tombstones).toHaveLength(1);
      // explicit tombstone used as-is
      expect(after.tombstones[0].closedAt).toBe(9999);
      expect(after.tombstones[0].closedVersion.counter).toBe(100);
      expect(after.tombstones[0].closedVersion.actorId).toBe('explicit-actor');
      // localLamport still ticked
      expect(after.localLamport).toBeGreaterThan(5);
    });

    it('CLOSE ticks localLamport', () => {
      const a = makeTab({ id: 'a', tabSlug: 'leads' });
      const state: TabsState = {
        tabs: [a],
        activeTabId: 'a',
        capModalPending: null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 5,
      };
      const after = reducer(state, { type: 'CLOSE', id: 'a' });
      expect(after.localLamport).toBeGreaterThan(5);
    });
  });

  // ---------------------------------------------------------------
  // PIN / UNPIN
  // ---------------------------------------------------------------
  describe('PIN / UNPIN', () => {
    it('PIN toggles pinned=true', () => {
      const a = makeTab({ id: 'a', pinned: false });
      const after = reducer(setUp([a], 'a'), { type: 'PIN', id: 'a' });
      expect(after.tabs[0].pinned).toBe(true);
    });

    // T-pinnedAt-1: PIN sets pinnedAt on the target tab (RED).
    it('PIN sets pinnedAt on the targeted tab', () => {
      const a = makeTab({ id: 'a', pinned: false });
      const state = { ...setUp([a], 'a'), localLamport: 5 };
      const after = reducer(state, { type: 'PIN', id: 'a' });
      expect(after.tabs[0].pinnedAt).toBeGreaterThan(0);
      expect(typeof after.tabs[0].pinnedAt).toBe('number');
    });

    // T-pinnedAt-2: two consecutive PINs produce different pinnedAt values.
    it('two consecutive PINs produce different pinnedAt values', () => {
      // Use fake timers so Date.now() ticks between calls.
      vi.useFakeTimers();
      const a = makeTab({ id: 'a', pinned: false });
      const b = makeTab({ id: 'b', pinned: false, tabSlug: 'orders' });
      const state = { ...setUp([a, b], 'a'), localLamport: 5 };
      const afterA = reducer(state, { type: 'PIN', id: 'a' });
      const pinnedA = afterA.tabs.find((t) => t.id === 'a')!.pinnedAt!;
      // Advance the fake clock so next Date.now() returns a larger value.
      vi.advanceTimersByTime(100);
      // Unpin then re-pin — the re-pin should get a fresh pinnedAt.
      const unpinned = reducer(afterA, { type: 'UNPIN', id: 'a' });
      const repinned = reducer(unpinned, { type: 'PIN', id: 'a' });
      const pinnedA2 = repinned.tabs.find((t) => t.id === 'a')!.pinnedAt!;
      expect(pinnedA2).toBeGreaterThan(pinnedA);
      vi.useRealTimers();
    });

    it('UNPIN toggles pinned=false', () => {
      const a = makeTab({ id: 'a', pinned: true });
      const after = reducer(setUp([a], 'a'), { type: 'UNPIN', id: 'a' });
      expect(after.tabs[0].pinned).toBe(false);
    });

    // T-2a.3: membershipVersion bumps
    it('PIN bumps membershipVersion of the targeted tab', () => {
      const a = makeTab({
        id: 'a',
        pinned: false,
        membershipVersion: makeLamport(5, ACTOR_A),
      });
      const state = { ...setUp([a], 'a'), localLamport: 5 };
      const after = reducer(state, { type: 'PIN', id: 'a' });
      expect(after.tabs[0].membershipVersion.counter).toBeGreaterThan(5);
      expect(after.tabs[0].membershipVersion.actorId).toBeTruthy();
      // localLamport ticked
      expect(after.localLamport).toBeGreaterThan(5);
    });

    it('UNPIN bumps membershipVersion of the targeted tab', () => {
      const a = makeTab({
        id: 'a',
        pinned: true,
        membershipVersion: makeLamport(5, ACTOR_A),
      });
      const state = { ...setUp([a], 'a'), localLamport: 5 };
      const after = reducer(state, { type: 'UNPIN', id: 'a' });
      expect(after.tabs[0].membershipVersion.counter).toBeGreaterThan(5);
      expect(after.tabs[0].membershipVersion.actorId).toBeTruthy();
      expect(after.localLamport).toBeGreaterThan(5);
    });

    // T-2a.3: ordering stability
    it('PIN does not reorder state.tabs', () => {
      const a = makeTab({ id: 'a', pinned: false });
      const b = makeTab({ id: 'b', pinned: false });
      const after = reducer(setUp([a, b], 'a'), { type: 'PIN', id: 'b' });
      expect(after.tabs.map((t) => t.id)).toEqual(['a', 'b']);
    });

    it('UNPIN does not reorder state.tabs', () => {
      const a = makeTab({ id: 'a', pinned: true });
      const b = makeTab({ id: 'b', pinned: false });
      const after = reducer(setUp([a, b], 'a'), { type: 'UNPIN', id: 'a' });
      expect(after.tabs.map((t) => t.id)).toEqual(['a', 'b']);
    });
  });

  // ---------------------------------------------------------------
  // ACTIVATE
  // ---------------------------------------------------------------
  describe('ACTIVATE', () => {
    it('sets activeTabId to the requested tab', () => {
      const a = makeTab({ id: 'a' });
      const b = makeTab({ id: 'b' });
      const after = reducer(setUp([a, b], 'a'), { type: 'ACTIVATE', id: 'b' });
      expect(after.activeTabId).toBe('b');
    });

    it('is a no-op when the tab does not exist', () => {
      const a = makeTab({ id: 'a' });
      const after = reducer(setUp([a], 'a'), {
        type: 'ACTIVATE',
        id: 'unknown',
      });
      expect(after.activeTabId).toBe('a');
    });

    // T-2a.3: membershipVersion bump
    it('bumps membershipVersion of the targeted tab', () => {
      const a = makeTab({
        id: 'a',
        membershipVersion: makeLamport(5, ACTOR_A),
      });
      const state = { ...setUp([a], 'a'), localLamport: 5 };
      const after = reducer(state, { type: 'ACTIVATE', id: 'a' });
      expect(after.tabs[0].membershipVersion.counter).toBeGreaterThan(5);
      expect(after.tabs[0].membershipVersion.actorId).toBeTruthy();
      expect(after.localLamport).toBeGreaterThan(5);
    });

    it('does not reorder state.tabs on ACTIVATE', () => {
      const a = makeTab({ id: 'a' });
      const b = makeTab({ id: 'b' });
      const c = makeTab({ id: 'c' });
      const after = reducer(setUp([a, b, c], 'c'), {
        type: 'ACTIVATE',
        id: 'a',
      });
      expect(after.tabs.map((t) => t.id)).toEqual(['a', 'b', 'c']);
    });
  });

  // ---------------------------------------------------------------
  // TOUCH
  // ---------------------------------------------------------------
  describe('TOUCH', () => {
    it('updates lastAccessedAt for the matching tab', () => {
      const a = makeTab({ id: 'a', lastAccessedAt: 100 });
      const after = reducer(setUp([a], 'a'), {
        type: 'TOUCH',
        id: 'a',
        at: 500,
      });
      expect(after.tabs[0].lastAccessedAt).toBe(500);
    });

    it('is a no-op when the tab does not exist', () => {
      const a = makeTab({ id: 'a' });
      const before = setUp([a], 'a');
      const after = reducer(before, {
        type: 'TOUCH',
        id: 'unknown',
        at: 500,
      });
      expect(after.tabs).toEqual(before.tabs);
      expect(after.activeTabId).toEqual(before.activeTabId);
    });

    // T-2a.3: membershipVersion bump
    it('bumps membershipVersion of the targeted tab', () => {
      const a = makeTab({
        id: 'a',
        membershipVersion: makeLamport(5, ACTOR_A),
      });
      const state = { ...setUp([a], 'a'), localLamport: 5 };
      const after = reducer(state, { type: 'TOUCH', id: 'a', at: 500 });
      expect(after.tabs[0].membershipVersion.counter).toBeGreaterThan(5);
      expect(after.tabs[0].membershipVersion.actorId).toBeTruthy();
      expect(after.localLamport).toBeGreaterThan(5);
    });

    it('does not reorder state.tabs on TOUCH', () => {
      const a = makeTab({ id: 'a' });
      const b = makeTab({ id: 'b' });
      const c = makeTab({ id: 'c' });
      const after = reducer(setUp([a, b, c], 'a'), {
        type: 'TOUCH',
        id: 'c',
        at: 500,
      });
      expect(after.tabs.map((t) => t.id)).toEqual(['a', 'b', 'c']);
    });
  });

  // ---------------------------------------------------------------
  // MOVE — reorder within the same group
  // ---------------------------------------------------------------
  describe('MOVE', () => {
    it('reorders a tab within the normal block by adjusting openedAt', () => {
      const a = makeTab({ id: 'a', openedAt: 100 });
      const b = makeTab({ id: 'b', openedAt: 200 });
      const c = makeTab({ id: 'c', openedAt: 300 });
      const after = reducer(setUp([a, b, c], 'a'), {
        type: 'MOVE',
        id: 'c',
        toIndex: 0,
      });
      // Visual order via sort key (openedAt ASC, id ASC).
      const sorted = [...after.tabs].sort(
        (x, y) => x.openedAt - y.openedAt || (x.id < y.id ? -1 : 1),
      );
      expect(sorted.map((t) => t.id)).toEqual(['c', 'a', 'b']);
    });

    it('reorders a tab within the pinned block by adjusting pinnedAt', () => {
      const a = makeTab({ id: 'a', pinned: true, pinnedAt: 100 });
      const b = makeTab({ id: 'b', pinned: true, pinnedAt: 200 });
      const c = makeTab({ id: 'c', pinned: true, pinnedAt: 300 });
      const after = reducer(setUp([a, b, c], 'a'), {
        type: 'MOVE',
        id: 'a',
        toIndex: 2,
      });
      const sorted = [...after.tabs].sort(
        (x, y) =>
          (x.pinnedAt ?? x.openedAt) - (y.pinnedAt ?? y.openedAt) ||
          (x.id < y.id ? -1 : 1),
      );
      expect(sorted.map((t) => t.id)).toEqual(['b', 'c', 'a']);
    });

    it('does not cross between pinned and normal groups', () => {
      const a = makeTab({ id: 'a', pinned: true, pinnedAt: 100 });
      const b = makeTab({ id: 'b', pinned: true, pinnedAt: 200 });
      const c = makeTab({ id: 'c', pinned: false, openedAt: 300 });
      const after = reducer(setUp([a, b, c], 'a'), {
        type: 'MOVE',
        id: 'a',
        toIndex: 5, // would be "into" the normal block
      });
      // 'a' is still pinned and still in the pinned block.
      expect(after.tabs.find((t) => t.id === 'a')?.pinned).toBe(true);
    });

    it('is a no-op when fromIndex === toIndex and does not tick Lamport', () => {
      const a = makeTab({ id: 'a', openedAt: 100 });
      const b = makeTab({ id: 'b', openedAt: 200 });
      const state = setUp([a, b], 'a');
      const after = reducer(state, { type: 'MOVE', id: 'a', toIndex: 0 });
      expect(after).toBe(state);
    });

    it('clamps toIndex to the valid range', () => {
      const a = makeTab({ id: 'a', openedAt: 100 });
      const b = makeTab({ id: 'b', openedAt: 200 });
      const after = reducer(setUp([a, b], 'a'), {
        type: 'MOVE',
        id: 'a',
        toIndex: 99,
      });
      // 'a' moves to the end (index 1) of the normal block.
      const sorted = [...after.tabs].sort(
        (x, y) => x.openedAt - y.openedAt || (x.id < y.id ? -1 : 1),
      );
      expect(sorted.map((t) => t.id)).toEqual(['b', 'a']);
    });

    it('is a no-op for an unknown tab id', () => {
      const a = makeTab({ id: 'a', openedAt: 100 });
      const state = setUp([a], 'a');
      const after = reducer(state, { type: 'MOVE', id: 'ghost', toIndex: 0 });
      expect(after).toBe(state);
    });

    it('moves the Dashboard (pinned) within the pinned block', () => {
      // BDD Drag & Drop — Escenario X: El Dashboard ahora se arrastra.
      const dashboard = makeTab({
        id: 'pinned-dashboard',
        pinned: true,
        pinnedAt: 0,
        openedAt: 0,
        appName: 'core',
        tabSlug: 'dashboard',
      });
      const tab2 = makeTab({
        id: 'tab-2',
        pinned: true,
        pinnedAt: 100,
        appName: 'core',
        tabSlug: 'leads',
      });
      const tab3 = makeTab({
        id: 'tab-3',
        pinned: true,
        pinnedAt: 200,
        appName: 'core',
        tabSlug: 'orders',
      });
      const after = reducer(setUp([dashboard, tab2, tab3], 'pinned-dashboard'), {
        type: 'MOVE',
        id: 'pinned-dashboard',
        toIndex: 2,
      });
      // Visual order after the move: tab2, tab3, dashboard.
      const sorted = [...after.tabs].sort(
        (a, b) =>
          (a.pinnedAt ?? a.openedAt) - (b.pinnedAt ?? b.openedAt) ||
          (a.id < b.id ? -1 : 1),
      );
      expect(sorted.map((t) => t.id)).toEqual(['tab-2', 'tab-3', 'pinned-dashboard']);
    });

    it('ticks the local Lamport counter on a real move', () => {
      const a = makeTab({ id: 'a', openedAt: 100 });
      const b = makeTab({ id: 'b', openedAt: 200 });
      const state = setUp([a, b], 'a');
      const after = reducer(state, { type: 'MOVE', id: 'a', toIndex: 1 });
      expect(after.localLamport).toBeGreaterThan(state.localLamport);
      const moved = after.tabs.find((t) => t.id === 'a');
      expect(moved?.membershipVersion.counter).toBeGreaterThan(1);
    });
  });

  // ---------------------------------------------------------------
  // REPLACE_ALL — Lamport + tombstone merge (13 scenarios from §2.6)
  // ---------------------------------------------------------------
  describe('REPLACE_ALL', () => {
    // Helper: builds a remote-state payload (Omit<TabsState, 'capModalPending'>)
    function remoteState(
      tabs: Tab[],
      overrides: Partial<Omit<TabsState, 'capModalPending'>> = {},
    ): Omit<TabsState, 'capModalPending'> {
      return {
        tabs,
        activeTabId: tabs[0]?.id ?? null,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 1,
        ...overrides,
      };
    }

    // ---- u1-1: no overlap, remote first, local appended ----
    it('merges remote-only + local-only with no overlap: remote order first, local appended', () => {
      const L1 = makeTab({
        id: 'a',
        tabSlug: 'leads',
        membershipVersion: makeLamport(1, ACTOR_A),
      });
      const L2 = makeTab({
        id: 'b',
        tabSlug: 'orders',
        membershipVersion: makeLamport(1, ACTOR_A),
      });
      const R1 = makeTab({
        id: 'x',
        tabSlug: 'dash',
        membershipVersion: makeLamport(2, ACTOR_B),
      });
      const R2 = makeTab({
        id: 'y',
        tabSlug: 'chat',
        membershipVersion: makeLamport(2, ACTOR_B),
      });

      const state: TabsState = {
        ...setUp([L1, L2], 'a'),
        lastSeenByActor: { [ACTOR_B]: 1 },
        localLamport: 2,
      };
      const after = reducer(state, {
        type: 'REPLACE_ALL',
        state: remoteState([R1, R2], {
          activeTabId: 'x',
          localLamport: 2,
          lastSeenByActor: { [ACTOR_A]: 2 },
        }),
      });
      // remote tabs in remote order, then local-only in local order
      expect(after.tabs.map((t) => t.id)).toEqual(['x', 'y', 'a', 'b']);
      // local activeTabId preserved (tab 'a' survives in merged)
      expect(after.activeTabId).toBe('a');
    });

    // ---- u1-2: same route collapse, tie counter (local wins, membershipVersion = maxLamport) ----
    it('collapses same-route tabs: local wins on tie, membershipVersion = maxLamport', () => {
      const L = makeTab({
        id: 'local-1',
        tabSlug: 'leads',
        membershipVersion: makeLamport(5, ACTOR_A),
      });
      const R = makeTab({
        id: 'remote-1',
        tabSlug: 'leads',
        membershipVersion: makeLamport(5, ACTOR_B),
      });

      const state: TabsState = {
        ...setUp([L], 'local-1'),
        localLamport: 5,
        lastSeenByActor: {},
      };
      const after = reducer(state, {
        type: 'REPLACE_ALL',
        state: remoteState([R], { activeTabId: 'remote-1', localLamport: 5 }),
      });

      expect(after.tabs).toHaveLength(1);
      // local id wins
      expect(after.tabs[0].id).toBe('local-1');
      // membershipVersion = maxLamport((5,A), (5,B)) = (5,B) since 'B' > 'A' lexicographically
      expect(after.tabs[0].membershipVersion.counter).toBe(5);
      expect(after.tabs[0].membershipVersion.actorId).toBe(ACTOR_B);
    });

    // ---- u1-3: same route, remote newer counter → local wins, mv bumps to max ----
    it('collapses same-route: remote newer counter, local id wins, membershipVersion = max', () => {
      const L = makeTab({
        id: 'local-1',
        tabSlug: 'leads',
        membershipVersion: makeLamport(5, ACTOR_A),
      });
      const R = makeTab({
        id: 'remote-1',
        tabSlug: 'leads',
        membershipVersion: makeLamport(7, ACTOR_B),
      });

      const state: TabsState = {
        ...setUp([L], 'local-1'),
        localLamport: 5,
        lastSeenByActor: {},
      };
      const after = reducer(state, {
        type: 'REPLACE_ALL',
        state: remoteState([R], { activeTabId: 'remote-1', localLamport: 7 }),
      });

      expect(after.tabs).toHaveLength(1);
      expect(after.tabs[0].id).toBe('local-1');
      expect(after.tabs[0].membershipVersion.counter).toBe(7);
      expect(after.tabs[0].membershipVersion.actorId).toBe(ACTOR_B);
    });

    // ---- u1-4: same route, same actor, remote stale → local wins ----
    it('collapses same-route: same actor, remote stale, local wins, mv unchanged', () => {
      const L = makeTab({
        id: 'local-1',
        tabSlug: 'leads',
        membershipVersion: makeLamport(5, ACTOR_A),
      });
      const R = makeTab({
        id: 'remote-1',
        tabSlug: 'leads',
        membershipVersion: makeLamport(3, ACTOR_A),
      });

      const state: TabsState = {
        ...setUp([L], 'local-1'),
        localLamport: 5,
        lastSeenByActor: {},
      };
      const after = reducer(state, {
        type: 'REPLACE_ALL',
        state: remoteState([R], { activeTabId: 'remote-1', localLamport: 3 }),
      });

      expect(after.tabs).toHaveLength(1);
      expect(after.tabs[0].id).toBe('local-1');
      // maxLamport((5,A), (3,A)) = (5,A)
      expect(after.tabs[0].membershipVersion.counter).toBe(5);
      expect(after.tabs[0].membershipVersion.actorId).toBe(ACTOR_A);
    });

    // ---- u1-5: remote tombstone dominates local tab → drop L ----
    it('drops local tab when remote tombstone strictly dominates its membershipVersion', () => {
      const L = makeTab({
        id: 'a',
        tabSlug: 'leads',
        membershipVersion: makeLamport(5, ACTOR_A),
      });
      const remoteTb: Tombstone = {
        routeKey: routeKey(L),
        closedAt: 2000,
        closedVersion: makeLamport(6, ACTOR_B),
      };

      const state: TabsState = {
        ...setUp([L], 'a'),
        localLamport: 5,
        lastSeenByActor: {},
      };
      const after = reducer(state, {
        type: 'REPLACE_ALL',
        state: {
          tabs: [],
          activeTabId: null,
          tombstones: [remoteTb],
          lastSeenByActor: {},
          localLamport: 6,
        },
      });

      // L dropped by remote tombstone
      expect(after.tabs).toHaveLength(0);
      expect(after.activeTabId).toBeNull();
    });

    // ---- u1-6: local tombstone dominates remote tab → drop R ----
    it('drops remote tab when local tombstone strictly dominates its membershipVersion', () => {
      const localTb: Tombstone = {
        routeKey: routeKey(makeTab({ tabSlug: 'leads' })),
        closedAt: 2000,
        closedVersion: makeLamport(6, ACTOR_A),
      };
      const R = makeTab({
        id: 'r',
        tabSlug: 'leads',
        membershipVersion: makeLamport(4, ACTOR_B),
      });

      const state: TabsState = {
        tabs: [],
        activeTabId: null,
        capModalPending: null,
        tombstones: [localTb],
        lastSeenByActor: {},
        localLamport: 6,
      };
      const after = reducer(state, {
        type: 'REPLACE_ALL',
        state: remoteState([R], { activeTabId: 'r', localLamport: 4 }),
      });

      // R dropped by local tombstone
      expect(after.tabs).toHaveLength(0);
    });

    // ---- u1-7: same counter remote tombstone, higher actorId → dominates (lexicographic strict >) ----
    it('drops local tab when remote tombstone at same counter but higher actorId (strict > via lexicographic)', () => {
      const L = makeTab({
        id: 'a',
        tabSlug: 'leads',
        membershipVersion: makeLamport(5, ACTOR_A),
      });
      const remoteTb: Tombstone = {
        routeKey: routeKey(L),
        closedAt: 2000,
        closedVersion: makeLamport(5, ACTOR_B),
      };

      const state: TabsState = {
        ...setUp([L], 'a'),
        localLamport: 5,
        lastSeenByActor: {},
      };
      const after = reducer(state, {
        type: 'REPLACE_ALL',
        state: {
          tabs: [],
          activeTabId: null,
          tombstones: [remoteTb],
          lastSeenByActor: {},
          localLamport: 5,
        },
      });

      // compareLamport((5,B), (5,A)) = 1 > 0 → tombstone dominates → L dropped
      expect(after.tabs).toHaveLength(0);
    });

    // ---- u2: remote activeTabId differs; local active survives → activeTabId unchanged ----
    it('preserves local activeTabId when local active survives in merged tabs', () => {
      const A = makeTab({ id: 'a', tabSlug: 'leads' });
      const B = makeTab({ id: 'b', tabSlug: 'orders' });

      const state: TabsState = {
        ...setUp([A, B], 'b'),
        localLamport: 2,
        lastSeenByActor: {},
      };
      const after = reducer(state, {
        type: 'REPLACE_ALL',
        state: remoteState([A, B], { activeTabId: 'a', localLamport: 3 }),
      });

      // local activeTabId preserved even though remote says 'a'
      expect(after.activeTabId).toBe('b');
      expect(after.tabs.map((t) => t.id)).toEqual(['a', 'b']);
    });

    // ---- u3-1: local active removed remotely (via tombstone), right neighbor survives ----
    it('picks right neighbor when local active tab is closed remotely (via tombstone)', () => {
      const A = makeTab({
        id: 'a',
        tabSlug: 'leads',
        membershipVersion: makeLamport(1, ACTOR_A),
      });
      const B = makeTab({
        id: 'b',
        tabSlug: 'orders',
        membershipVersion: makeLamport(2, ACTOR_A),
      });
      const C = makeTab({
        id: 'c',
        tabSlug: 'chat',
        membershipVersion: makeLamport(3, ACTOR_A),
      });

      const state: TabsState = {
        ...setUp([A, B, C], 'b'),
        localLamport: 3,
        lastSeenByActor: {},
      };
      // remote closed B — includes a tombstone for B's route
      const remoteTbB: Tombstone = {
        routeKey: routeKey(B),
        closedAt: 2000,
        closedVersion: makeLamport(4, ACTOR_B),
      };
      const after = reducer(state, {
        type: 'REPLACE_ALL',
        state: remoteState([A, C], {
          activeTabId: 'c',
          localLamport: 4,
          tombstones: [remoteTbB],
        }),
      });

      expect(after.tabs.map((t) => t.id)).toEqual(['a', 'c']);
      // right neighbor of B (index 1) is C (index 2) → C chosen
      expect(after.activeTabId).toBe('c');
    });

    // ---- u3-2: local active removed, right neighbor gone, left neighbor chosen ----
    it('picks left neighbor when right neighbor also closed remotely (via tombstones)', () => {
      const A = makeTab({
        id: 'a',
        tabSlug: 'leads',
        membershipVersion: makeLamport(1, ACTOR_A),
      });
      const B = makeTab({
        id: 'b',
        tabSlug: 'orders',
        membershipVersion: makeLamport(2, ACTOR_A),
      });
      const C = makeTab({
        id: 'c',
        tabSlug: 'chat',
        membershipVersion: makeLamport(3, ACTOR_A),
      });

      const state: TabsState = {
        ...setUp([A, B, C], 'b'),
        localLamport: 3,
        lastSeenByActor: {},
      };
      // remote closed B and C — includes tombstones for both
      const remoteTbB: Tombstone = {
        routeKey: routeKey(B),
        closedAt: 2000,
        closedVersion: makeLamport(4, ACTOR_B),
      };
      const remoteTbC: Tombstone = {
        routeKey: routeKey(C),
        closedAt: 2001,
        closedVersion: makeLamport(4, ACTOR_B),
      };
      const after = reducer(state, {
        type: 'REPLACE_ALL',
        state: remoteState([A], {
          activeTabId: 'a',
          localLamport: 4,
          tombstones: [remoteTbB, remoteTbC],
        }),
      });

      expect(after.tabs.map((t) => t.id)).toEqual(['a']);
      // right neighbor C is gone → left neighbor A chosen
      expect(after.activeTabId).toBe('a');
    });

    // ---- u3-3: local active removed, both neighbors gone → merged[0] or null ----
    it('returns null activeTabId when local active removed and no neighbors survive (via tombstones)', () => {
      const A = makeTab({
        id: 'a',
        tabSlug: 'leads',
        membershipVersion: makeLamport(1, ACTOR_A),
      });
      const B = makeTab({
        id: 'b',
        tabSlug: 'orders',
        membershipVersion: makeLamport(2, ACTOR_A),
      });

      const state: TabsState = {
        ...setUp([A, B], 'b'),
        localLamport: 2,
        lastSeenByActor: {},
      };
      // remote closed both — includes tombstones for A and B
      const remoteTbA: Tombstone = {
        routeKey: routeKey(A),
        closedAt: 2000,
        closedVersion: makeLamport(3, ACTOR_B),
      };
      const remoteTbB: Tombstone = {
        routeKey: routeKey(B),
        closedAt: 2001,
        closedVersion: makeLamport(3, ACTOR_B),
      };
      const after = reducer(state, {
        type: 'REPLACE_ALL',
        state: {
          tabs: [],
          activeTabId: null,
          tombstones: [remoteTbA, remoteTbB],
          lastSeenByActor: {},
          localLamport: 3,
        },
      });

      expect(after.tabs).toHaveLength(0);
      expect(after.activeTabId).toBeNull();
    });

    // ---- capModalPending preserved ----
    it('preserves local capModalPending through REPLACE_ALL', () => {
      const A = makeTab({ id: 'a', tabSlug: 'leads' });
      const pending = makeTab({ id: 'p', tabSlug: 'pending' });
      const R = makeTab({ id: 'x', tabSlug: 'chat' });

      const state: TabsState = {
        tabs: [A],
        activeTabId: 'a',
        capModalPending: pending,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 1,
      };
      const after = reducer(state, {
        type: 'REPLACE_ALL',
        state: remoteState([R], { activeTabId: 'x', localLamport: 2 }),
      });

      expect(after.capModalPending).toEqual(pending);
    });

    // ---- lastSeenByActor per-actor merge ----
    it('merges lastSeenByActor per-actor (max per actor, not global max)', () => {
      const A = makeTab({ id: 'a', tabSlug: 'leads' });
      const state: TabsState = {
        ...setUp([A], 'a'),
        lastSeenByActor: { [ACTOR_A]: 5, [ACTOR_B]: 2 },
        localLamport: 5,
      };
      const after = reducer(state, {
        type: 'REPLACE_ALL',
        state: remoteState([A], {
          activeTabId: 'a',
          lastSeenByActor: { [ACTOR_A]: 3, [ACTOR_B]: 7, 'actor-C': 4 },
          localLamport: 7,
        }),
      });

      // per-actor max: A→max(5,3)=5, B→max(2,7)=7, C→max(−,4)=4
      expect(after.lastSeenByActor).toEqual({
        [ACTOR_A]: 5,
        [ACTOR_B]: 7,
        'actor-C': 4,
      });
    });

    // ---- localLamport tick on receive ----
    it('ticks localLamport to max(local, remote) + 1 on REPLACE_ALL', () => {
      const A = makeTab({ id: 'a', tabSlug: 'leads' });
      const state: TabsState = {
        ...setUp([A], 'a'),
        localLamport: 10,
        lastSeenByActor: {},
      };
      const after = reducer(state, {
        type: 'REPLACE_ALL',
        state: remoteState([A], { activeTabId: 'a', localLamport: 12 }),
      });

      // max(10, 12) + 1 = 13
      expect(after.localLamport).toBe(13);
    });

    // ---- tombstone union keeps strict-max by closedVersion ----
    it('keeps strict-max closedVersion when both sides have a tombstone for the same route', () => {
      const route = routeKey(makeTab({ tabSlug: 'leads' }));
      const localTb: Tombstone = {
        routeKey: route,
        closedAt: 1000,
        closedVersion: makeLamport(7, ACTOR_A),
      };
      const remoteTb: Tombstone = {
        routeKey: route,
        closedAt: 2000,
        closedVersion: makeLamport(5, ACTOR_B),
      };

      const state: TabsState = {
        tabs: [],
        activeTabId: null,
        capModalPending: null,
        tombstones: [localTb],
        lastSeenByActor: {},
        localLamport: 7,
      };
      const after = reducer(state, {
        type: 'REPLACE_ALL',
        state: {
          tabs: [],
          activeTabId: null,
          tombstones: [remoteTb],
          lastSeenByActor: {},
          localLamport: 5,
        },
      });

      expect(after.tombstones).toHaveLength(1);
      // local (7,A) > remote (5,B) → local kept
      expect(after.tombstones[0].closedVersion.counter).toBe(7);
      expect(after.tombstones[0].closedVersion.actorId).toBe(ACTOR_A);
    });

    // ---- MAX_TOMBSTONES eviction ----
    it('evicts oldest tombstones beyond MAX_TOMBSTONES (50)', () => {
      // This test verifies the bounded tombstone list property.
      // We construct 51 local tombstones and merge with one remote, expecting 50.
      const tbs: Tombstone[] = [];
      for (let i = 0; i < 51; i++) {
        tbs.push({
          routeKey: `route-resolved|sellium|tab-${i}|Comp`,
          closedAt: i,
          closedVersion: makeLamport(i + 1, ACTOR_A),
        });
      }
      const state: TabsState = {
        tabs: [],
        activeTabId: null,
        capModalPending: null,
        tombstones: tbs,
        lastSeenByActor: {},
        localLamport: 51,
      };
      const after = reducer(state, {
        type: 'REPLACE_ALL',
        state: { tabs: [], activeTabId: null, tombstones: [], lastSeenByActor: {}, localLamport: 51 },
      });

      // merged tombstones = union, then bounded to 50
      expect(after.tombstones.length).toBeLessThanOrEqual(50);
      // The oldest (closedAt=0) should be evicted
      expect(after.tombstones.find((tb) => tb.closedAt === 0)).toBeUndefined();
      // The newest (closedAt=50) should survive
      expect(after.tombstones.find((tb) => tb.closedAt === 50)).toBeDefined();
    });
  });

  // ---------------------------------------------------------------
  // CLEAR / SEED
  // ---------------------------------------------------------------
  describe('CLEAR / SEED', () => {
    it('CLEAR resets to INITIAL_TABS_STATE', () => {
      const a = makeTab({ id: 'a' });
      const after = reducer(setUp([a], 'a'), { type: 'CLEAR' });
      expect(after).toEqual(INITIAL_TABS_STATE);
    });

    it('SEED replaces tabs and activates the first', () => {
      const a = makeTab({ id: 'a' });
      const b = makeTab({ id: 'b' });
      const after = reducer(setUp(), { type: 'SEED', tabs: [a, b] });
      expect(after.tabs).toHaveLength(2);
      expect(after.activeTabId).toBe('a');
      expect(after.capModalPending).toBeNull();
    });

    it('SEED with empty tabs sets activeTabId to null', () => {
      const after = reducer(setUp(), { type: 'SEED', tabs: [] });
      expect(after.activeTabId).toBeNull();
    });

    // T-2a.5: SEED initializes causal fields
    it('SEED initializes tombstones to []', () => {
      const a = makeTab({ id: 'a' });
      const after = reducer(
        {
          tabs: [],
          activeTabId: null,
          capModalPending: null,
          tombstones: [{ routeKey: 'x', closedAt: 1, closedVersion: makeLamport(5, ACTOR_A) }],
          lastSeenByActor: { [ACTOR_A]: 10 },
          localLamport: 20,
        },
        { type: 'SEED', tabs: [a] },
      );
      expect(after.tombstones).toEqual([]);
      expect(after.lastSeenByActor).toEqual({});
      expect(after.localLamport).toBe(1);
    });
  });

  // ---------------------------------------------------------------
  // CAP_REJECTED / CAP_RESOLVED
  // ---------------------------------------------------------------
  describe('CAP_REJECTED / CAP_RESOLVED', () => {
    it('CAP_REJECTED parks the candidate', () => {
      const pending = makeTab({ id: 'p' });
      const after = reducer(setUp(), {
        type: 'CAP_REJECTED',
        pendingTab: pending,
      });
      expect(after.capModalPending).toBe(pending);
    });

    it('CAP_RESOLVED clears the candidate', () => {
      const pending = makeTab({ id: 'p' });
      const state: TabsState = {
        tabs: [],
        activeTabId: null,
        capModalPending: pending,
        tombstones: [],
        lastSeenByActor: {},
        localLamport: 1,
      };
      const after = reducer(state, { type: 'CAP_RESOLVED' });
      expect(after.capModalPending).toBeNull();
    });
  });
});
