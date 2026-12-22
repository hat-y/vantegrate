import { describe, expect, it } from 'vitest';
import { reducer } from '../reducer';
import { orderForBar } from '../orderForBar';
import { INITIAL_TABS_STATE, type Tab, type TabsState } from '../types';

function tab(id: string, over: Partial<Tab> = {}): Tab {
  return {
    id,
    kind: 'route-resolved',
    appName: 'sellium',
    tabSlug: id,
    componentKey: id,
    label: id,
    pinned: false,
    openedAt: 5000,
    lastAccessedAt: 5000,
    membershipVersion: { counter: 1, actorId: 'seed' },
    ...over,
  };
}

const stateOf = (tabs: Tab[]): TabsState => ({ ...INITIAL_TABS_STATE, tabs, activeTabId: tabs[0].id });
const ids = (s: TabsState) => {
  const { pinned, normal } = orderForBar(s.tabs);
  return [...pinned, ...normal].map((t) => t.id).join('');
};
const move = (s: TabsState, id: string, toIndex: number) => reducer(s, { type: 'MOVE', id, toIndex });

describe('MOVE with equal or adjacent timestamps', () => {
  const same = () => stateOf(['a', 'b', 'c', 'd'].map((id) => tab(id)));

  it.each([
    ['a', 3, 'bcda'],
    ['d', 0, 'dabc'],
    ['d', 1, 'adbc'],
    ['b', 0, 'bacd'],
    ['b', 2, 'acbd'],
  ])('tabs opened in the same instant: %s to %i gives %s', (id, to, expected) => {
    expect(ids(move(same(), id, to))).toBe(expected);
  });

  it('works for pinned tabs pinned in the same instant', () => {
    const s = stateOf([...['a', 'b', 'c'].map((id) => tab(id, { pinned: true, pinnedAt: 9 })), tab('z')]);
    expect(ids(move(s, 'c', 0))).toBe('cabz');
  });

  it('keeps working after many moves into the same gap', () => {
    let s = stateOf(['a', 'b', 'c', 'd'].map((id, i) => tab(id, { openedAt: 1_800_000_000_000 + i })));
    for (let i = 0; i < 40; i++) {
      const before = ids(s);
      s = move(s, before[2], 1);
      expect(ids(s)).toBe(before[0] + before[2] + before[1] + before[3]);
    }
  });
});

describe('a reorder reaches the other window', () => {
  it('keeps the newer order when merging, so that window does not write the old one back', () => {
    const open = stateOf([tab('a', { openedAt: 1 }), tab('b', { openedAt: 2 }), tab('c', { openedAt: 3 })]);
    const moved = move(open, 'c', 0);
    const merged = reducer(open, { type: 'REPLACE_ALL', state: moved });
    expect(ids(merged)).toBe('cab');
  });

  it('does not take an older order back', () => {
    const open = stateOf([tab('a', { openedAt: 1 }), tab('b', { openedAt: 2 })]);
    const moved = move(open, 'b', 0);
    const merged = reducer(moved, { type: 'REPLACE_ALL', state: open });
    expect(ids(merged)).toBe('ba');
  });
});
