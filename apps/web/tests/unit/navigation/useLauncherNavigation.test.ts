// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// useLauncherNavigation.test.ts — unit tests for the client hook.
// Covers: REQ-DYN-001, REQ-DYN-007, REQ-DYN-008.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useLauncherNavigation } from '@/custom/components/navigation/useLauncherNavigation';

// Mock fetch globally
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// Mock customNavigation to return a known minimal static nav
vi.mock('@/custom/navigation/customNavigation', () => ({
  customNavigation: vi.fn(() => [
    {
      ID: 'app-sellium',
      NAME: 'sellium',
      LABEL: 'Sellium',
      ICON: null,
      SORT_ORDER: 1,
      tabs: [
        {
          ID: 'tab-sellium-customers',
          APP_ID: 'app-sellium',
          LABEL: 'Clientes',
          COMPONENT_KEY: 'CustomerPage',
          SORT_ORDER: 1,
          SLUG: 'customers',
        },
      ],
    },
  ]),
}));

describe('useLauncherNavigation (REQ-DYN-001/007/008)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: successful empty response
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ---- REQ-DYN-001: hydrates from /api/objects ----

  it('calls GET /api/objects on mount', async () => {
    const { result } = renderHook(() => useLauncherNavigation());

    expect(result.current.isLoading).toBe(true);

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(mockFetch).toHaveBeenCalledWith('/api/objects');
  });

  it('merges dynamic objects into static nav', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => [
        { apiName: 'Lead__c', pluralLabel: 'Leads', isActive: true },
      ],
    });

    const { result } = renderHook(() => useLauncherNavigation());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // Should have 2 tabs: 1 static + 1 dynamic
    const sellium = result.current.apps.find((a) => a.NAME === 'sellium')!;
    expect(sellium.tabs).toHaveLength(2);
    expect(sellium.tabs[1].LABEL).toBe('Leads');
  });

  it('handles unwrapped { items: [...] } response shape', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        items: [{ apiName: 'Lead__c', pluralLabel: 'Leads', isActive: true }],
      }),
    });

    const { result } = renderHook(() => useLauncherNavigation());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    const sellium = result.current.apps.find((a) => a.NAME === 'sellium')!;
    expect(sellium.tabs).toHaveLength(2);
  });

  // ---- REQ-DYN-007: ≤ 30 s TTL cache ----

  it('returns cached result on second render within TTL', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => [{ apiName: 'Lead__c', pluralLabel: 'Leads', isActive: true }],
    });

    const { result, rerender } = renderHook(() => useLauncherNavigation());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    const fetchCount = mockFetch.mock.calls.length;

    // Re-render — should use cache, no new fetch
    rerender();
    expect(mockFetch.mock.calls.length).toBe(fetchCount);
  });

  it('refresh() forces a re-fetch', async () => {
    let callCount = 0;
    mockFetch.mockImplementation(() => {
      callCount++;
      return Promise.resolve({
        ok: true,
        json: async () => [
          { apiName: `Obj${callCount}`, pluralLabel: `Label${callCount}`, isActive: true },
        ],
      });
    });

    const { result } = renderHook(() => useLauncherNavigation());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    const callsBeforeRefresh = mockFetch.mock.calls.length;

    await act(async () => {
      await result.current.refresh();
    });

    expect(mockFetch.mock.calls.length).toBeGreaterThan(callsBeforeRefresh);
  });

  // ---- Failure mode ----

  it('returns static-only nav with error on fetch failure', async () => {
    mockFetch.mockRejectedValue(new Error('Network error'));

    const { result } = renderHook(() => useLauncherNavigation());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toBeInstanceOf(Error);
    // Should still have the static tab
    const sellium = result.current.apps.find((a) => a.NAME === 'sellium')!;
    expect(sellium.tabs).toHaveLength(1);
  });

  it('returns static-only nav on non-ok response', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({}),
    });

    const { result } = renderHook(() => useLauncherNavigation());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toBeInstanceOf(Error);
    expect(
      result.current.apps.find((a) => a.NAME === 'sellium')!.tabs,
    ).toHaveLength(1);
  });

  // ---- isLoading / error flags ----

  it('sets isLoading true during fetch and false after', async () => {
    let resolvePromise: (v: unknown) => void;
    const promise = new Promise((resolve) => {
      resolvePromise = resolve;
    });
    mockFetch.mockReturnValue(promise);

    const { result } = renderHook(() => useLauncherNavigation());

    expect(result.current.isLoading).toBe(true);

    await act(async () => {
      resolvePromise!({
        ok: true,
        json: async () => [],
      });
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
  });
});
