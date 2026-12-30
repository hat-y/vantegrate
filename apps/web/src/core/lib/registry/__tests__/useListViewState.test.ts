// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// useListViewState.test.ts — exercises the URL-state hook + pure helpers.
// We mock next/navigation and capture the URL the hook writes via the
// mocked router.replace() — the hook's only URL-writer.
//
// REQ-FE-URL-001 / REQ-FE-SORT-001..004 / REQ-FE-PAGE-002..005.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Helpers ───────────────────────────────────────────────────────────────

interface CapturedWrite {
  url: string;
  args: unknown[];
}

interface MockNav {
  searchParams: URLSearchParams;
  pathname: string;
  replace: ReturnType<typeof vi.fn>;
  replaceCalls: CapturedWrite[];
  push: ReturnType<typeof vi.fn>;
  back: ReturnType<typeof vi.fn>;
  refresh: ReturnType<typeof vi.fn>;
}

function makeMockNav(searchParams: URLSearchParams = new URLSearchParams(), pathname = '/sellium/orders'): MockNav {
  const replaceCalls: CapturedWrite[] = [];
  const replace = vi.fn((url: string, ...args: unknown[]) => {
    replaceCalls.push({ url, args });
  });
  return {
    searchParams,
    pathname,
    replace,
    replaceCalls,
    push: vi.fn(),
    back: vi.fn(),
    refresh: vi.fn(),
  };
}

let currentMock: MockNav;

vi.mock('next/navigation', () => ({
  useSearchParams: () => currentMock.searchParams,
  usePathname: () => currentMock.pathname,
  useRouter: () => ({
    replace: (...args: unknown[]) => currentMock.replace(...args),
    push: (...args: unknown[]) => currentMock.push(...args),
    back: (...args: unknown[]) => currentMock.back(...args),
    refresh: (...args: unknown[]) => currentMock.refresh(...args),
  }),
}));

import {
  parseSort,
  serializeSort,
  parseMode,
  parsePage,
  parsePageSize,
  cycleSortKey,
  useListViewState,
} from '../useListViewState';
import { renderHook, act } from '@testing-library/react';

beforeEach(() => {
  currentMock = makeMockNav();
});

// ─── Pure helpers ───────────────────────────────────────────────────────────

describe('parseSort', () => {
  it('returns [] for null / undefined / empty', () => {
    expect(parseSort(null)).toEqual([]);
    expect(parseSort(undefined)).toEqual([]);
    expect(parseSort('')).toEqual([]);
  });

  it('parses a single asc key', () => {
    expect(parseSort('Name')).toEqual([{ field: 'Name', direction: 'asc' }]);
  });

  it('parses a single desc key (leading dash)', () => {
    expect(parseSort('-Name')).toEqual([{ field: 'Name', direction: 'desc' }]);
  });

  it('parses a multi-key CSV', () => {
    expect(parseSort('-Name,Status')).toEqual([
      { field: 'Name', direction: 'desc' },
      { field: 'Status', direction: 'asc' },
    ]);
  });

  it('drops empty entries from the CSV', () => {
    expect(parseSort('Name,,Status')).toEqual([
      { field: 'Name', direction: 'asc' },
      { field: 'Status', direction: 'asc' },
    ]);
  });

  it('caps the result at MAX_SORT_KEYS=5', () => {
    const csv = 'A,B,C,D,E,F,G';
    expect(parseSort(csv)).toHaveLength(5);
  });
});

describe('serializeSort', () => {
  it('round-trips through parseSort for a single key', () => {
    const sort = [{ field: 'Name', direction: 'asc' as const }];
    expect(parseSort(serializeSort(sort))).toEqual(sort);
  });

  it('round-trips through parseSort for a multi-key', () => {
    const sort = [
      { field: 'Name', direction: 'desc' as const },
      { field: 'Status', direction: 'asc' as const },
    ];
    expect(parseSort(serializeSort(sort))).toEqual(sort);
  });

  it('returns "" for an empty sort', () => {
    expect(serializeSort([])).toBe('');
  });
});

describe('parseMode', () => {
  it('defaults to cursor mode', () => {
    expect(parseMode(new URLSearchParams())).toBe('cursor');
  });

  it('returns legacy when ?legacy=offset', () => {
    expect(parseMode(new URLSearchParams('legacy=offset'))).toBe('legacy');
  });

  it('ignores other legacy values', () => {
    expect(parseMode(new URLSearchParams('legacy=other'))).toBe('cursor');
  });
});

describe('parsePage', () => {
  it('returns 1 for null / undefined / empty', () => {
    expect(parsePage(null)).toBe(1);
    expect(parsePage(undefined)).toBe(1);
    expect(parsePage('')).toBe(1);
  });

  it('parses a positive integer', () => {
    expect(parsePage('3')).toBe(3);
  });

  it('clamps non-positive values to 1', () => {
    expect(parsePage('0')).toBe(1);
    expect(parsePage('-1')).toBe(1);
  });

  it('clamps garbage to 1', () => {
    expect(parsePage('abc')).toBe(1);
  });
});

describe('parsePageSize', () => {
  it('defaults to 20', () => {
    expect(parsePageSize(new URLSearchParams())).toBe(20);
  });

  it('reads ?limit (cursor) when present', () => {
    expect(parsePageSize(new URLSearchParams('limit=50'))).toBe(50);
  });

  it('falls back to ?pageSize (legacy)', () => {
    expect(parsePageSize(new URLSearchParams('pageSize=10'))).toBe(10);
  });

  it('prefers ?limit when both are set', () => {
    expect(parsePageSize(new URLSearchParams('limit=50&pageSize=10'))).toBe(50);
  });
});

describe('cycleSortKey', () => {
  it('replaces with asc when clicking a different column (no shift)', () => {
    expect(cycleSortKey([{ field: 'Name', direction: 'desc' }], 'Status', false)).toEqual([
      { field: 'Status', direction: 'asc' },
    ]);
  });

  it('cycles asc → desc on the active column (no shift)', () => {
    expect(cycleSortKey([{ field: 'Name', direction: 'asc' }], 'Name', false)).toEqual([
      { field: 'Name', direction: 'desc' },
    ]);
  });

  it('cycles desc → none on the active column (no shift)', () => {
    expect(cycleSortKey([{ field: 'Name', direction: 'desc' }], 'Name', false)).toEqual([]);
  });

  it('cycles none → asc on the active column (no shift, second click on cleared sort)', () => {
    // After clearing, the sort array is empty and clicking again should
    // restart the cycle at asc.
    expect(cycleSortKey([], 'Name', false)).toEqual([{ field: 'Name', direction: 'asc' }]);
  });

  it('appends asc on shift+click of a new column', () => {
    expect(cycleSortKey([{ field: 'Name', direction: 'desc' }], 'Status', true)).toEqual([
      { field: 'Name', direction: 'desc' },
      { field: 'Status', direction: 'asc' },
    ]);
  });

  it('cycles the existing key on shift+click of an already-shifted column', () => {
    // Existing array: [Name asc]. Shift+click Name → desc (cycle).
    expect(cycleSortKey([{ field: 'Name', direction: 'asc' }], 'Name', true)).toEqual([
      { field: 'Name', direction: 'desc' },
    ]);
  });

  it('drops a key on shift+click of an existing desc column (none state)', () => {
    // Existing array: [Name desc]. Shift+click Name → drop (none).
    expect(cycleSortKey([{ field: 'Name', direction: 'desc' }], 'Name', true)).toEqual([]);
  });

  it('preserves sibling keys when shift+click drops the target', () => {
    // Existing array: Name desc, Status asc. Shift+click Status (asc) → desc.
    // The comment block in the design says shift+click asc → desc.
    expect(
      cycleSortKey(
        [
          { field: 'Name', direction: 'desc' },
          { field: 'Status', direction: 'asc' },
        ],
        'Status',
        true,
      ),
    ).toEqual([
      { field: 'Name', direction: 'desc' },
      { field: 'Status', direction: 'desc' },
    ]);
  });
});

// ─── Hook integration (router.replace captured) ─────────────────────────────

describe('useListViewState (hook)', () => {
  it('parses the initial state from the URL', () => {
    currentMock = makeMockNav(new URLSearchParams('sort=-Name&page=2&limit=50'));
    const { result } = renderHook(() => useListViewState('Order'));
    const [state] = result.current;
    expect(state.sort).toEqual([{ field: 'Name', direction: 'desc' }]);
    expect(state.page).toBe(2);
    expect(state.pageSize).toBe(50);
    expect(state.mode).toBe('cursor');
  });

  it('cycleSort writes ?sort= via router.replace (never push)', () => {
    currentMock = makeMockNav();
    const { result } = renderHook(() => useListViewState('Order'));
    act(() => result.current[1].cycleSort('Name', false));
    expect(currentMock.replace).toHaveBeenCalledTimes(1);
    // The new address already asks the server for the rows: a refresh asks for them twice.
    expect(currentMock.refresh).not.toHaveBeenCalled();
    expect(currentMock.push).not.toHaveBeenCalled();
    expect(currentMock.replaceCalls[0]!.url).toBe('/sellium/orders?sort=Name');
  });

  it('cycleSort clears ?page= when the sort changes (reset to page 1)', () => {
    currentMock = makeMockNav(new URLSearchParams('page=3'));
    const { result } = renderHook(() => useListViewState('Order'));
    act(() => result.current[1].cycleSort('Name', false));
    expect(currentMock.replaceCalls[0]!.url).toBe('/sellium/orders?sort=Name');
  });

  it('setPage omits ?page= when going to page 1', () => {
    currentMock = makeMockNav(new URLSearchParams('page=3'));
    const { result } = renderHook(() => useListViewState('Order'));
    act(() => result.current[1].setPage(1));
    expect(currentMock.replaceCalls[0]!.url).toBe('/sellium/orders');
  });

  it('setPage is a no-op when already on page 1 with a clean URL', () => {
    currentMock = makeMockNav();
    const { result } = renderHook(() => useListViewState('Order'));
    act(() => result.current[1].setPage(1));
    expect(currentMock.replaceCalls).toHaveLength(0);
  });

  it('setPage writes ?page=N for N>1', () => {
    currentMock = makeMockNav();
    const { result } = renderHook(() => useListViewState('Order'));
    act(() => result.current[1].setPage(4));
    expect(currentMock.replaceCalls[0]!.url).toBe('/sellium/orders?page=4');
  });

  it('setPageSize in cursor mode writes ?limit= and omits ?pageSize', () => {
    currentMock = makeMockNav();
    const { result } = renderHook(() => useListViewState('Order'));
    act(() => result.current[1].setPageSize(50));
    expect(currentMock.replaceCalls[0]!.url).toBe('/sellium/orders?limit=50');
  });

  it('setPageSize in legacy mode writes ?pageSize= and omits ?limit', () => {
    currentMock = makeMockNav(new URLSearchParams('legacy=offset'));
    const { result } = renderHook(() => useListViewState('Order'));
    act(() => result.current[1].setPageSize(10));
    expect(currentMock.replaceCalls[0]!.url).toBe('/sellium/orders?legacy=offset&pageSize=10');
  });

  it('setPageSize with default (20) deletes the param to keep the URL minimal', () => {
    currentMock = makeMockNav(new URLSearchParams('limit=50'));
    const { result } = renderHook(() => useListViewState('Order'));
    act(() => result.current[1].setPageSize(20));
    expect(currentMock.replaceCalls[0]!.url).toBe('/sellium/orders');
  });

  it('setPageSize always clears ?page= so the next view starts at the first page', () => {
    currentMock = makeMockNav(new URLSearchParams('page=4'));
    const { result } = renderHook(() => useListViewState('Order'));
    act(() => result.current[1].setPageSize(50));
    expect(currentMock.replaceCalls[0]!.url).toBe('/sellium/orders?limit=50');
  });
});
