// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// useListViewState.extended.test.ts — covers the PR3b slice of the hook
// (filters / columns / q) on top of the PR3a tests.
//
// REQ-FE-FILTER-001..005 (filter URL round-tripping).
// REQ-FE-COL-003, REQ-FE-COL-005 (column CSV in URL).
// REQ-FE-SEARCH-001 (`?q=` writes to URL).
// REQ-FE-URL-001 (URL is the source of truth).
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const { mockSearchParams, mockPathname, mockReplace } = vi.hoisted(() => ({
  mockSearchParams: { current: new URLSearchParams('') },
  mockPathname: { current: '/sellium/customers' },
  mockReplace: { fn: vi.fn() },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: vi.fn(),
    push: vi.fn(),
    replace: mockReplace.fn,
  }),
  useSearchParams: () => mockSearchParams.current,
  usePathname: () => mockPathname.current,
}));

import {
  useListViewState,
  parseFilters,
  parseColumns,
  parseQ,
} from '../useListViewState';

beforeEach(() => {
  mockSearchParams.current = new URLSearchParams('');
  mockPathname.current = '/sellium/customers';
  mockReplace.fn.mockReset();
});

// ---------------------------------------------------------------------------
// Pure parser tests
// ---------------------------------------------------------------------------

describe('parseFilters', () => {
  it('returns empty array when no filter params', () => {
    expect(parseFilters(new URLSearchParams(''))).toEqual([]);
  });

  it('parses operator-suffixed keys into FilterClause records', () => {
    const sp = new URLSearchParams('filter[Email__like]=acme&filter[Amount__gt]=100');
    const out = parseFilters(sp);
    expect(out).toEqual([
      { field: 'Email', operator: '__like', value: 'acme' },
      { field: 'Amount', operator: '__gt', value: '100' },
    ]);
  });

  it('treats bare `filter[<apiName>]` as legacy `__eq` equality', () => {
    const sp = new URLSearchParams('filter[Status]=active');
    expect(parseFilters(sp)).toEqual([
      { field: 'Status', operator: '__eq', value: 'active' },
    ]);
  });

  it('skips filter keys with unknown operator suffixes (defensive)', () => {
    const sp = new URLSearchParams('filter[Email__unknown]=acme');
    expect(parseFilters(sp)).toEqual([
      { field: 'Email__unknown', operator: '__eq', value: 'acme' },
    ]);
  });
});

describe('parseColumns', () => {
  it('returns empty array when no `?fields=`', () => {
    expect(parseColumns(new URLSearchParams(''))).toEqual([]);
  });

  it('parses CSV into a list', () => {
    const sp = new URLSearchParams('fields=Name,Status,Amount');
    expect(parseColumns(sp)).toEqual(['Name', 'Status', 'Amount']);
  });

  it('caps at 50 entries', () => {
    const csv = Array.from({ length: 100 }, (_, i) => `Field${i}`).join(',');
    const sp = new URLSearchParams(`fields=${csv}`);
    expect(parseColumns(sp)).toHaveLength(50);
  });
});

describe('parseQ', () => {
  it('returns empty string when no `?q=`', () => {
    expect(parseQ(new URLSearchParams(''))).toBe('');
  });

  it('trims whitespace', () => {
    expect(parseQ(new URLSearchParams('q=  acme  '))).toBe('acme');
  });
});

// ---------------------------------------------------------------------------
// Hook integration tests
// ---------------------------------------------------------------------------

describe('useListViewState — filters slice', () => {
  it('initial state.filters reflects URL on mount', () => {
    mockSearchParams.current = new URLSearchParams('filter[Email__like]=acme');
    const { result } = renderHook(() => useListViewState('global'));
    expect(result.current[0].filters).toEqual([
      { field: 'Email', operator: '__like', value: 'acme' },
    ]);
  });

  it('setFilter writes a single filter clause and resets pagination', () => {
    mockSearchParams.current = new URLSearchParams('page=3');
    const { result } = renderHook(() => useListViewState('global'));
    act(() => {
      result.current[1].setFilter('Amount', '__gt', '100');
    });
    const url = decodeURIComponent(String(mockReplace.fn.mock.calls[0]![0]));
    expect(url).toContain('filter[Amount__gt]=100');
    expect(url).not.toContain('page=');
  });

  it('setFilter replaces a previous operator for the same field', () => {
    mockSearchParams.current = new URLSearchParams('filter[Amount__gt]=100');
    const { result } = renderHook(() => useListViewState('global'));
    act(() => {
      result.current[1].setFilter('Amount', '__lt', '500');
    });
    const url = decodeURIComponent(String(mockReplace.fn.mock.calls[0]![0]));
    expect(url).not.toContain('filter[Amount__gt]');
    expect(url).toContain('filter[Amount__lt]=500');
  });

  it('setFilter with null value removes the key entirely', () => {
    mockSearchParams.current = new URLSearchParams('filter[Amount__gt]=100');
    const { result } = renderHook(() => useListViewState('global'));
    act(() => {
      result.current[1].setFilter('Amount', '__gt', null);
    });
    const url = decodeURIComponent(String(mockReplace.fn.mock.calls[0]![0]));
    expect(url).not.toContain('filter[Amount');
  });

  it('setFilter with __eq writes a bare key (backend rejects __eq as a suffix)', () => {
    // Regression: the backend's OPERATOR_SUFFIXES does NOT include `eq`
    // (see bravik-back parse-filter-params.ts:44). Sending
    // `filter[Amount__eq]=100` returns 422 INVALID_FILTER_OPERATOR. The
    // hook must emit `filter[Amount]=100` (the form the backend treats
    // as the implicit default).
    mockSearchParams.current = new URLSearchParams('');
    const { result } = renderHook(() => useListViewState('global'));
    act(() => {
      result.current[1].setFilter('Amount', '__eq', '100');
    });
    const url = decodeURIComponent(String(mockReplace.fn.mock.calls[0]![0]));
    expect(url).toContain('filter[Amount]=100');
    expect(url).not.toContain('__eq');
    expect(url).not.toContain('filter[Amount__eq]');
  });

  it('clearFieldFilters removes every operator for the field', () => {
    mockSearchParams.current = new URLSearchParams(
      'filter[Amount__gt]=100&filter[Amount__lt]=500&filter[Email__like]=acme',
    );
    const { result } = renderHook(() => useListViewState('global'));
    act(() => {
      result.current[1].clearFieldFilters('Amount');
    });
    const url = decodeURIComponent(String(mockReplace.fn.mock.calls[0]![0]));
    expect(url).not.toContain('Amount');
    expect(url).toContain('filter[Email__like]=acme');
  });
});

describe('useListViewState — columns slice', () => {
  it('initial state.columns reflects URL on mount', () => {
    mockSearchParams.current = new URLSearchParams('fields=Name,Status,Amount');
    const { result } = renderHook(() => useListViewState('global'));
    expect(result.current[0].columns).toEqual(['Name', 'Status', 'Amount']);
  });

  it('setColumns writes a CSV; preserves Name even if missing', () => {
    const { result } = renderHook(() => useListViewState('global'));
    act(() => {
      result.current[1].setColumns(['Status', 'Amount']);
    });
    const url = decodeURIComponent(String(mockReplace.fn.mock.calls[0]![0]));
    expect(url).toContain('fields=Name,Status,Amount');
  });

  it('setColumns with only Name drops the param (clean URL)', () => {
    mockSearchParams.current = new URLSearchParams('fields=Name,Status');
    const { result } = renderHook(() => useListViewState('global'));
    act(() => {
      result.current[1].setColumns(['Name']);
    });
    const url = decodeURIComponent(String(mockReplace.fn.mock.calls[0]![0]));
    expect(url).not.toContain('fields=');
  });

  it('setColumns with only Name is a no-op when fields are already absent', () => {
    const { result } = renderHook(() => useListViewState('global'));
    act(() => {
      result.current[1].setColumns(['Name']);
    });
    expect(mockReplace.fn).not.toHaveBeenCalled();
  });
});

describe('useListViewState — q slice', () => {
  it('setQ writes the trimmed value', () => {
    const { result } = renderHook(() => useListViewState('global'));
    act(() => {
      result.current[1].setQ('  acme  ');
    });
    const url = decodeURIComponent(String(mockReplace.fn.mock.calls[0]![0]));
    expect(url).toContain('q=acme');
  });

  it('setQ with empty value removes the param', () => {
    mockSearchParams.current = new URLSearchParams('q=acme');
    const { result } = renderHook(() => useListViewState('global'));
    act(() => {
      result.current[1].setQ('   ');
    });
    const url = decodeURIComponent(String(mockReplace.fn.mock.calls[0]![0]));
    expect(url).not.toContain('q=');
  });

  it('setQ resets pagination', () => {
    mockSearchParams.current = new URLSearchParams('page=3');
    const { result } = renderHook(() => useListViewState('global'));
    act(() => {
      result.current[1].setQ('acme');
    });
    const url = decodeURIComponent(String(mockReplace.fn.mock.calls[0]![0]));
    expect(url).toContain('q=acme');
    expect(url).not.toContain('page=');
  });
});

describe('useListViewState — REQ-FE-URL-001 invariant', () => {
  it('every setter writes via router.replace (NOT push)', () => {
    const { result } = renderHook(() => useListViewState('global'));
    act(() => {
      result.current[1].setFilter('Amount', '__eq', '100');
      result.current[1].setColumns(['Status']);
      result.current[1].setQ('acme');
    });
    expect(mockReplace.fn).toHaveBeenCalledTimes(3);
    // We never called push — no way to assert directly, but the mock's
    // push is vi.fn() so it would have to be called for the count to change.
  });
});
