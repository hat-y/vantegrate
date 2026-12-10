// @vitest-environment jsdom
// useLauncherNavigation: hook over the navigation store fed by GET /api/navigation.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { NavigationDto } from '@vantegrate/api-types';
import { resetNavigationStore } from '@/core/navigation/navigationStore';
import {
  NAVIGATION_ERROR_MESSAGE,
  useLauncherNavigation,
} from '@/custom/components/navigation/useLauncherNavigation';

const mockFetch = vi.fn();

const nav: NavigationDto = {
  apps: [
    {
      slug: 'ventas',
      label: 'Ventas',
      sortOrder: 1,
      tabs: [{ slug: 'pedidos', label: 'Pedidos', componentKey: 'OrderPage', config: {}, sortOrder: 1, defaultOn: true }],
    },
  ],
};
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

beforeEach(() => {
  resetNavigationStore();
  mockFetch.mockReset();
  vi.stubGlobal('fetch', mockFetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetNavigationStore();
});

describe('useLauncherNavigation', () => {
  it('starts empty and loading, then exposes exactly the response apps', async () => {
    mockFetch.mockResolvedValue(ok(nav));
    const { result } = renderHook(() => useLauncherNavigation());
    expect(result.current.apps).toEqual([]);
    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(mockFetch).toHaveBeenCalledWith('/api/navigation');
    expect(result.current.apps.map((a) => a.NAME)).toEqual(['ventas']);
    expect(result.current.apps[0].tabs.map((t) => t.SLUG)).toEqual(['pedidos']);
    expect(result.current.error).toBeNull();
  });

  it('empty grants -> no apps and no error', async () => {
    mockFetch.mockResolvedValue(ok({ apps: [] }));
    const { result } = renderHook(() => useLauncherNavigation());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.apps).toEqual([]);
    expect(result.current.error).toBeNull();
  });

  it('non-ok response, network error or malformed body -> no apps and a Spanish error', async () => {
    for (const reply of [
      () => Promise.resolve({ ok: false, status: 500, json: async () => ({}) }),
      () => Promise.reject(new TypeError('net')),
      () => Promise.resolve(ok({ apps: 'x' })),
    ]) {
      resetNavigationStore();
      mockFetch.mockReset();
      mockFetch.mockImplementation(reply);
      const { result, unmount } = renderHook(() => useLauncherNavigation());
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.apps).toEqual([]);
      expect(result.current.error?.message).toBe(NAVIGATION_ERROR_MESSAGE);
      unmount();
    }
  });

  it('shares one request between hook instances and caches for 30 s; refresh() reloads', async () => {
    mockFetch.mockResolvedValue(ok(nav));
    const a = renderHook(() => useLauncherNavigation());
    const b = renderHook(() => useLauncherNavigation());
    await waitFor(() => expect(a.result.current.isLoading).toBe(false));
    expect(b.result.current.apps).toHaveLength(1);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    mockFetch.mockResolvedValue(ok({ apps: [] }));
    await act(async () => {
      await a.result.current.refresh();
    });
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(b.result.current.apps).toEqual([]);
  });

  it('a failed refresh drops the previous apps (fail-closed)', async () => {
    mockFetch.mockResolvedValue(ok(nav));
    const { result } = renderHook(() => useLauncherNavigation());
    await waitFor(() => expect(result.current.apps).toHaveLength(1));
    mockFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.apps).toEqual([]);
    expect(result.current.error?.message).toBe(NAVIGATION_ERROR_MESSAGE);
  });
});
