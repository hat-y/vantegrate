// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { clearSetupVisits, readSetupVisits, recordSetupVisit } from '../setupRecents';

beforeEach(() => localStorage.clear());

describe('Setup pages entered in this browser', () => {
  it('keeps the newest first, one entry per page and at most eight', () => {
    for (let i = 0; i < 10; i += 1) recordSetupVisit(`/setup/a/${i}`, i);
    recordSetupVisit('/setup/a/5', 100);
    const visits = readSetupVisits();
    expect(visits).toHaveLength(8);
    expect(visits.slice(0, 2)).toEqual([
      { href: '/setup/a/5', at: 100 },
      { href: '/setup/a/9', at: 9 },
    ]);
    clearSetupVisits();
    expect(readSetupVisits()).toEqual([]);
  });

  it('reads nothing from a broken store', () => {
    localStorage.setItem('setup-recent-pages', '{"x":1}');
    expect(readSetupVisits()).toEqual([]);
  });
});
