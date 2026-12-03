import { describe, it, expect } from 'vitest';
import {
  compareLamport,
  maxLamport,
  TABS_SCHEMA_VERSION,
  type LamportVersion,
  type Tab,
  type Tombstone,
  type TabsState,
} from '../types';

// ---------------------------------------------------------------------------
// Compile-time type shape checks — fail at transpile time if types are wrong.
// ---------------------------------------------------------------------------

// LamportVersion shape
const _lamportCheck: LamportVersion = { counter: 1, actorId: 'A' };
void _lamportCheck;

// Tab includes membershipVersion (required — see negative check below)
const _tabMembershipCheck: Tab = {
  id: 'x',
  kind: 'route-resolved',
  appName: 'sellium',
  tabSlug: 'leads',
  componentKey: 'X',
  label: 'Leads',
  pinned: false,
  openedAt: 1000,
  lastAccessedAt: 2000,
  membershipVersion: { counter: 1, actorId: 'A' },
};
void _tabMembershipCheck;

// Negative compile-time check: a Tab WITHOUT membershipVersion must fail to compile.
// If membershipVersion is ever relaxed to optional, this assignment still compiles
// and the @ts-expect-error directive will report "Unused @ts-expect-error directive",
// failing this test file's compilation.
const _incompleteTab = {
  id: 'x',
  kind: 'route-resolved' as const,
  appName: 'sellium',
  tabSlug: 'leads',
  componentKey: 'X',
  label: 'Leads',
  pinned: false,
  openedAt: 1000,
  lastAccessedAt: 2000,
};
// @ts-expect-error — membershipVersion is REQUIRED on Tab (Slice 1 contract)
const _tabRequiresMembershipVersion: Tab = _incompleteTab;
void _tabRequiresMembershipVersion;

// Tombstone shape
const _tombstoneCheck: Tombstone = {
  routeKey: 'route-resolved:sellium:leads:X',
  closedAt: 3000,
  closedVersion: { counter: 2, actorId: 'A' },
};
void _tombstoneCheck;

// TabsState includes tombstones, lastSeenByActor, localLamport (all required)
const _tabsStateCheck: TabsState = {
  tabs: [],
  activeTabId: null,
  capModalPending: null,
  tombstones: [],
  lastSeenByActor: {},
  localLamport: 1,
};
void _tabsStateCheck;

// Negative compile-time check: a TabsState missing the new causal fields must
// fail to compile. If any of tombstones / lastSeenByActor / localLamport is ever
// relaxed to optional, this assignment still compiles and the @ts-expect-error
// directive will report "Unused @ts-expect-error directive", failing compile.
const _incompleteTabsState = {
  tabs: [],
  activeTabId: null,
  capModalPending: null,
};
// @ts-expect-error — tombstones / lastSeenByActor / localLamport are REQUIRED on TabsState (Slice 1 contract)
const _tabsStateRequiresCausalFields: TabsState = _incompleteTabsState;
void _tabsStateRequiresCausalFields;

// ---------------------------------------------------------------------------
// Runtime tests (will fail until compareLamport / maxLamport are implemented)
// ---------------------------------------------------------------------------

describe('compareLamport', () => {
  it('orders by counter first (3,A) < (5,B)', () => {
    const a: LamportVersion = { counter: 3, actorId: 'A' };
    const b: LamportVersion = { counter: 5, actorId: 'B' };
    expect(compareLamport(a, b)).toBeLessThan(0);
  });

  it('uses actorId as tie-breaker when counters are equal (5,A) < (5,B)', () => {
    const a: LamportVersion = { counter: 5, actorId: 'A' };
    const b: LamportVersion = { counter: 5, actorId: 'B' };
    expect(compareLamport(a, b)).toBeLessThan(0);
  });

  it('is symmetric — (5,B) > (5,A)', () => {
    const a: LamportVersion = { counter: 5, actorId: 'B' };
    const b: LamportVersion = { counter: 5, actorId: 'A' };
    expect(compareLamport(a, b)).toBeGreaterThan(0);
  });

  it('returns 0 for equal versions', () => {
    const a: LamportVersion = { counter: 7, actorId: 'X' };
    const b: LamportVersion = { counter: 7, actorId: 'X' };
    expect(compareLamport(a, b)).toBe(0);
  });
});

describe('maxLamport', () => {
  it('picks the lexicographically greater version (by counter)', () => {
    const a: LamportVersion = { counter: 5, actorId: 'A' };
    const b: LamportVersion = { counter: 7, actorId: 'B' };
    expect(maxLamport(a, b)).toEqual(b);
  });

  it('picks the lexicographically greater version (by actorId on tie)', () => {
    const a: LamportVersion = { counter: 5, actorId: 'B' };
    const b: LamportVersion = { counter: 5, actorId: 'A' };
    expect(maxLamport(a, b)).toEqual(a);
  });

  it('returns a when equal', () => {
    const a: LamportVersion = { counter: 1, actorId: 'Z' };
    const b: LamportVersion = { counter: 1, actorId: 'Z' };
    expect(maxLamport(a, b)).toEqual(a);
  });
});

describe('TABS_SCHEMA_VERSION', () => {
  it('is v2', () => {
    expect(TABS_SCHEMA_VERSION).toBe('v2');
  });
});
