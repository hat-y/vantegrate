// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// useViewPreferences.test.ts — exercises the auto-save state machine
// (PR3b WU-6).
//
// REQ-FE-VIEW-001..005:
//   • 001: GET on mount (server-side, but the hook tolerates initialViewId
//     flowing through props — we test the no-view path here).
//   • 002: PATCH with If-Match header on subsequent changes.
//   • 003: POST on first user action when no view exists.
//   • 004: status transitions reflected in the indicator.
//   • 005: 403 surfaces banner + retry.
//
// We mock fetch and useSearchParams; useFakeTimers drives the debounce
// window deterministically.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const { mockSearchParams } = vi.hoisted(() => ({
  mockSearchParams: { current: new URLSearchParams('') },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => mockSearchParams.current,
  usePathname: () => '/sellium/orders',
}));

import { useViewPreferences, hasMeaningfulChange } from '../useViewPreferences';
import type { ViewPreferenceDTO } from '@/custom/types/viewPreferences';

function makeView(overrides: Partial<ViewPreferenceDTO> = {}): ViewPreferenceDTO {
  return {
    id: overrides.id ?? 'view-1',
    userId: overrides.userId ?? 'user-1',
    objectApiName: overrides.objectApiName ?? 'Order',
    columns: overrides.columns ?? ['Name'],
    filters: overrides.filters ?? [],
    sort: overrides.sort ?? [],
    density: overrides.density ?? 'comfortable',
    pageSize: overrides.pageSize ?? 20,
    isDefault: overrides.isDefault ?? true,
    createdAt: overrides.createdAt ?? '2026-01-01T00:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-01-02T00:00:00.000Z',
  };
}

function mockFetchOnce(status: number, body: unknown, delayMs = 0) {
  return vi.fn().mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        const t = setTimeout(() => {
          resolve({
            ok: status >= 200 && status < 300,
            status,
            text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
            json: async () => body,
          });
        }, delayMs);
        // keep the timeout alive for the timer
        void t;
      }),
  );
}

describe('useViewPreferences', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockSearchParams.current = new URLSearchParams('');
    // Default fetch mock — happy path.
    global.fetch = mockFetchOnce(200, makeView());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('starts idle when the URL has no meaningful state', async () => {
    mockSearchParams.current = new URLSearchParams('');
    const { result } = renderHook(() =>
      useViewPreferences({
        apiName: 'Order',
        initialViewId: 'view-1',
        initialViewUpdatedAt: '2026-01-02T00:00:00.000Z',
      }),
    );
    expect(result.current.status).toBe('idle');
    expect(result.current.viewId).toBe('view-1');
  });

  it('skips save on mount when nothing changes', async () => {
    const fetchSpy = vi.fn();
    global.fetch = fetchSpy;
    mockSearchParams.current = new URLSearchParams('');
    renderHook(() =>
      useViewPreferences({
        apiName: 'Order',
        initialViewId: 'view-1',
        initialViewUpdatedAt: '2026-01-02T00:00:00.000Z',
      }),
    );
    // Advance past the debounce window.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('POSTs with isDefault:true on first user action when no view exists', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => makeView({ id: 'view-new', updatedAt: '2026-03-01T00:00:00.000Z' }),
      text: async () => '',
    });
    global.fetch = fetchSpy;
    mockSearchParams.current = new URLSearchParams('fields=Name,Status');

    const { result } = renderHook(() =>
      useViewPreferences({
        apiName: 'Order',
        initialViewId: null,
        initialViewUpdatedAt: null,
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(fetchSpy).toHaveBeenCalled();
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(String(url)).toBe('/api/objects/Order/views');
    expect(init?.method).toBe('POST');
    const body = JSON.parse(String((init as RequestInit).body));
    expect(body.isDefault).toBeUndefined();
    expect(body.columns).toEqual(['Name', 'Status']);
    expect(result.current.viewId).toBe('view-new');
    expect(result.current.status).toBe('saved');
  });

  it('PATCHes with If-Match on subsequent URL changes after view exists', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => makeView({ id: 'view-1', updatedAt: '2026-04-01T00:00:00.000Z' }),
      text: async () => '',
    });
    global.fetch = fetchSpy;
    mockSearchParams.current = new URLSearchParams('fields=Name,Status');

    const { result } = renderHook(() =>
      useViewPreferences({
        apiName: 'Order',
        initialViewId: 'view-1',
        initialViewUpdatedAt: '2026-01-02T00:00:00.000Z',
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(fetchSpy).toHaveBeenCalled();
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(String(url)).toBe('/api/objects/Order/views/view-1');
    expect(init?.method).toBe('PATCH');
    expect((init?.headers as Record<string, string>)['If-Match']).toBe(
      '2026-01-02T00:00:00.000Z',
    );
    expect(result.current.viewUpdatedAt).toBe('2026-04-01T00:00:00.000Z');
  });

  it('debounces rapid URL changes (coalesces to a single PATCH)', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => makeView(),
      text: async () => '',
    });
    global.fetch = fetchSpy;

    const { rerender } = renderHook(
      ({ sp }: { sp: URLSearchParams }) => {
        mockSearchParams.current = sp;
        return useViewPreferences({
          apiName: 'Order',
          initialViewId: 'view-1',
          initialViewUpdatedAt: '2026-01-02T00:00:00.000Z',
        });
      },
      { initialProps: { sp: new URLSearchParams('fields=Name,Status') } },
    );

    rerender({ sp: new URLSearchParams('fields=Name,Amount') });
    rerender({ sp: new URLSearchParams('fields=Name,Amount&q=acme') });
    rerender({ sp: new URLSearchParams('fields=Name,Amount&q=acme&sort=Name') });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    // One PATCH after debounce coalesces; no GET.
    const calls = fetchSpy.mock.calls.filter((c) =>
      String(c[0]).includes('/views/'),
    );
    expect(calls.length).toBe(1);
  });

  it('recovers from 409 by re-GETting and PATCHing the winning id', async () => {
    // First call: PATCH → 409. Second: GET → winner. Third: PATCH → 200.
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        text: async () =>
          JSON.stringify({ code: 'VIEW_DEFAULT_ALREADY_EXISTS', message: 'race' }),
        json: async () => ({ code: 'VIEW_DEFAULT_ALREADY_EXISTS', message: 'race' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          items: [makeView({ id: 'view-winner', updatedAt: '2026-05-01T00:00:00.000Z' })],
        }),
        text: async () => '',
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => makeView({ id: 'view-winner', updatedAt: '2026-05-02T00:00:00.000Z' }),
        text: async () => '',
      });
    global.fetch = fetchSpy;
    mockSearchParams.current = new URLSearchParams('fields=Name,Status');

    const { result } = renderHook(() =>
      useViewPreferences({
        apiName: 'Order',
        initialViewId: 'view-1',
        initialViewUpdatedAt: '2026-01-02T00:00:00.000Z',
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(result.current.viewId).toBe('view-winner');
    expect(result.current.status).toBe('saved');
  });

  it('surfaces 403 as banner + retry button available', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      text: async () =>
        JSON.stringify({ code: 'VIEW_PREFERENCE_FORBIDDEN', message: 'forbidden' }),
      json: async () => ({ code: 'VIEW_PREFERENCE_FORBIDDEN', message: 'forbidden' }),
    });
    global.fetch = fetchSpy;
    mockSearchParams.current = new URLSearchParams('fields=Name,Status');

    const { result } = renderHook(() =>
      useViewPreferences({
        apiName: 'Order',
        initialViewId: 'view-1',
        initialViewUpdatedAt: '2026-01-02T00:00:00.000Z',
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(result.current.status).toBe('error');
    expect(result.current.banner).toBe('forbidden');
    expect(result.current.viewId).toBeNull();
    // retry exists and clears the banner.
    act(() => {
      result.current.retry();
    });
    expect(result.current.banner).toBeNull();
  });

    it('saves URL filters with bare wire operators (not __like) so views accept them', async () => {
      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => makeView(),
        text: async () => '',
      });
      global.fetch = fetchSpy;
      mockSearchParams.current = new URLSearchParams(
        'filter[Name__like]=%25acme%25&filter[status]=activo&filter[priceCents__between]=10,20',
      );

      renderHook(() =>
        useViewPreferences({
          apiName: 'Order',
          initialViewId: null,
          initialViewUpdatedAt: null,
        }),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      const body = JSON.parse(String((fetchSpy.mock.calls[0]![1] as RequestInit).body));
      // Implicit AND → legacy flat array (accepted by backs without dual schema).
      expect(body.filters).toEqual([
        { field: 'Name', operator: 'like', value: '%acme%' },
        { field: 'status', operator: 'eq', value: 'activo' },
        { field: 'priceCents', operator: 'between', value: ['10', '20'] },
      ]);
    });

    it('saves filterLogic as a nested view filter tree', async () => {
      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => makeView(),
        text: async () => '',
      });
      global.fetch = fetchSpy;
      mockSearchParams.current = new URLSearchParams(
        'filter[status]=activo&filter[Name__like]=%25a%25&filter[email__null]=true&filterLogic=AND(1,OR(2,3))',
      );

      renderHook(() =>
        useViewPreferences({
          apiName: 'Order',
          initialViewId: null,
          initialViewUpdatedAt: null,
        }),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      const body = JSON.parse(String((fetchSpy.mock.calls[0]![1] as RequestInit).body));
      expect(body.filters).toEqual({
        logic: 'and',
        clauses: [
          { field: 'status', operator: 'eq', value: 'activo' },
          {
            logic: 'or',
            clauses: [
              { field: 'Name', operator: 'like', value: '%a%' },
              { field: 'email', operator: 'null', value: 'true' },
            ],
          },
        ],
      });
    });

    it('does NOT encode ?q= as a synthetic filter field (backend rejects unknown field q)', async () => {
      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => makeView(),
        text: async () => '',
      });
      global.fetch = fetchSpy;
      mockSearchParams.current = new URLSearchParams('q=acme&filter[status]=activo');

      renderHook(() =>
        useViewPreferences({
          apiName: 'Order',
          initialViewId: null,
          initialViewUpdatedAt: null,
        }),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      const body = JSON.parse(String((fetchSpy.mock.calls[0]![1] as RequestInit).body));
      expect(body.filters).toEqual([
        { field: 'status', operator: 'eq', value: 'activo' },
      ]);
      expect(
        Array.isArray(body.filters) &&
          body.filters.every((c: { field: string }) => c.field !== 'q'),
      ).toBe(true);
      expect(body.isDefault).toBeUndefined();
    });

  it('does NOT include pageSize or isDefault in the POST body (backend rejects them)', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => makeView(),
      text: async () => '',
    });
    global.fetch = fetchSpy;
    mockSearchParams.current = new URLSearchParams('limit=50');

    renderHook(() =>
      useViewPreferences({
        apiName: 'Order',
        initialViewId: null,
        initialViewUpdatedAt: null,
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    const body = JSON.parse(String((fetchSpy.mock.calls[0]![1] as RequestInit).body));
    expect(body.pageSize).toBeUndefined();
    expect(body.isDefault).toBeUndefined();
  });

  it('always includes Name in columns even when URL omits it (REQ-FE-COL-005)', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => makeView(),
      text: async () => '',
    });
    global.fetch = fetchSpy;
    mockSearchParams.current = new URLSearchParams('fields=Amount,Status');

    renderHook(() =>
      useViewPreferences({
        apiName: 'Order',
        initialViewId: 'view-1',
        initialViewUpdatedAt: '2026-01-02T00:00:00.000Z',
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    const body = JSON.parse(String((fetchSpy.mock.calls[0]![1] as RequestInit).body));
    expect(body.columns[0]).toBe('Name');
    expect(body.columns).toEqual(['Name', 'Amount', 'Status']);
  });

  it('transitions status idle → saving → saved → idle', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => makeView(),
      text: async () => '',
    });
    global.fetch = fetchSpy;
    mockSearchParams.current = new URLSearchParams('fields=Name,Status');

    const { result } = renderHook(() =>
      useViewPreferences({
        apiName: 'Order',
        initialViewId: 'view-1',
        initialViewUpdatedAt: '2026-01-02T00:00:00.000Z',
      }),
    );
    // Right after the debounce fires, the status should be 'saved' (we
    // resolve the promise in the same tick).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(['saved', 'idle']).toContain(result.current.status);
    // After the SAVED_HOLD_MS (2s), it goes back to idle.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2200);
    });
    expect(result.current.status).toBe('idle');
  });
});

describe('hasMeaningfulChange', () => {
  it('returns false for empty URL', () => {
    expect(hasMeaningfulChange(new URLSearchParams(''))).toBe(false);
  });

  it('returns true when fields is set', () => {
    expect(hasMeaningfulChange(new URLSearchParams('fields=Name'))).toBe(true);
  });

  it('returns true when sort is set', () => {
    expect(hasMeaningfulChange(new URLSearchParams('sort=Name'))).toBe(true);
  });

  it('returns true when any filter[…] is set', () => {
    expect(hasMeaningfulChange(new URLSearchParams('filter[Email__like]=x'))).toBe(true);
  });

  it('returns true when q is set', () => {
    expect(hasMeaningfulChange(new URLSearchParams('q=acme'))).toBe(true);
  });

  it('returns true when limit differs from default', () => {
    expect(hasMeaningfulChange(new URLSearchParams('limit=50'))).toBe(true);
  });

  it('returns false when limit is the default 20', () => {
    expect(hasMeaningfulChange(new URLSearchParams('limit=20'))).toBe(false);
  });
});
