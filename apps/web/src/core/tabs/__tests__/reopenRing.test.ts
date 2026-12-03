

import { describe, it, expect, beforeEach } from 'vitest';
import {
  pushToRing,
  popFromRing,
  clearRing,
  ringSize,
  _setRingForTest,
  _getRingSnapshotForTest,
} from '../reopenRing';
import type { Tab } from '../types';

function makeTab(id: string): Tab {
  return {
    id,
    kind: 'route-resolved',
    appName: 'sellium',
    tabSlug: 'leads',
    componentKey: 'BravikLeadsPage',
    label: 'Leads',
    pinned: false,
    openedAt: 1,
    lastAccessedAt: 1,
    membershipVersion: { counter: 1, actorId: 'test-actor' },
  };
}

describe('reopenRing', () => {
  beforeEach(() => {
    _setRingForTest([]);
  });

  it('pushToRing inserts at the front', () => {
    pushToRing(makeTab('a'));
    pushToRing(makeTab('b'));
    const snap = _getRingSnapshotForTest();
    expect(snap[0].id).toBe('b');
    expect(snap[1].id).toBe('a');
  });

  it('popFromRing returns the newest and removes it', () => {
    pushToRing(makeTab('a'));
    pushToRing(makeTab('b'));
    expect(popFromRing()?.id).toBe('b');
    expect(ringSize()).toBe(1);
  });

  it('popFromRing returns undefined when empty', () => {
    expect(popFromRing()).toBeUndefined();
  });

  it('caps at 10 entries (FIFO oldest eviction)', () => {
    for (let i = 0; i < 12; i++) pushToRing(makeTab(`t${i}`));
    expect(ringSize()).toBe(10);
    const snap = _getRingSnapshotForTest();
    // Newest is t11 (front), oldest is t2 (because t0 and t1 were FIFO-evicted).
    expect(snap[0].id).toBe('t11');
    expect(snap[9].id).toBe('t2');
  });

  it('clearRing empties the ring', () => {
    pushToRing(makeTab('a'));
    pushToRing(makeTab('b'));
    clearRing();
    expect(ringSize()).toBe(0);
  });

  it('round-trips push → pop in newest-first order', () => {
    pushToRing(makeTab('1'));
    pushToRing(makeTab('2'));
    pushToRing(makeTab('3'));
    expect(popFromRing()?.id).toBe('3');
    expect(popFromRing()?.id).toBe('2');
    expect(popFromRing()?.id).toBe('1');
    expect(popFromRing()).toBeUndefined();
  });
});
