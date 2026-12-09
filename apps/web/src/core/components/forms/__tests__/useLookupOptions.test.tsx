// @vitest-environment jsdom

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';

const fetchLookupOptions = vi.fn();
vi.mock('../lookupOptions', () => ({
  fetchLookupOptions: (...args: unknown[]) => fetchLookupOptions(...args),
}));

const { useLookupOptions } = await import('../useLookupOptions');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('useLookupOptions', () => {
  it('uses the seeded options and never fetches', () => {
    const seeded = [{ value: '1', label: 'Uno' }];
    const { result } = renderHook(() => useLookupOptions('customer', seeded), {
      wrapper: QueryTestWrapper,
    });
    expect(result.current).toBe(seeded);
    expect(fetchLookupOptions).not.toHaveBeenCalled();
  });

  it('fetches the target when nothing was seeded', async () => {
    fetchLookupOptions.mockResolvedValue([{ value: '2', label: 'Dos' }]);
    const { result } = renderHook(() => useLookupOptions('customer', undefined), {
      wrapper: QueryTestWrapper,
    });
    expect(result.current).toEqual([]);
    await waitFor(() => expect(result.current).toEqual([{ value: '2', label: 'Dos' }]));
    expect(fetchLookupOptions).toHaveBeenCalledWith('customer');
  });

  it('refetches when the target changes and stays empty on failure', async () => {
    fetchLookupOptions.mockImplementation(async (target: string) => {
      if (target === 'broken') throw new Error('boom');
      return [{ value: target, label: target }];
    });
    const { result, rerender } = renderHook(
      ({ target }: { target: string | null }) => useLookupOptions(target, undefined),
      { wrapper: QueryTestWrapper, initialProps: { target: 'a' as string | null } },
    );
    await waitFor(() => expect(result.current).toEqual([{ value: 'a', label: 'a' }]));
    rerender({ target: 'broken' });
    await waitFor(() => expect(fetchLookupOptions).toHaveBeenCalledWith('broken'));
    await waitFor(() => expect(result.current).toEqual([]));
    rerender({ target: null });
    expect(result.current).toEqual([]);
  });
});
