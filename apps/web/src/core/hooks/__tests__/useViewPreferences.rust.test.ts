// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// Saving against the Rust views contract: quoted-version If-Match, 412 -> re-GET
// + one retry, second 412 -> Spanish message (no loop).
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useViewPreferences } from '../useViewPreferences';
import { viewContent } from '@/core/lib/listView';
import type { ViewPreferenceDTO } from '@/core/types/viewPreferences';

const view = (version: number) => ({ id: 'view-1', version, savedByPerson: true }) as ViewPreferenceDTO;

const res = (status: number, body: unknown) => ({
  ok: status < 300,
  status,
  text: async () => JSON.stringify(body),
  json: async () => body,
});
const stale = res(412, { code: 'PRECONDITION_FAILED', status: 412 });

async function save(fetchSpy: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('fetch', fetchSpy);
  const { result } = renderHook(() => useViewPreferences('Order__c', view(4)));
  await act(async () => {
    await result.current.save(viewContent(new URLSearchParams('fields=Name,Status'), []), {
      columns: true,
      filters: false,
      sort: false,
      pageSize: false,
    });
  });
  return result;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useViewPreferences (Rust views)', () => {
  it('PATCHes with the quoted version', async () => {
    const spy = vi.fn().mockResolvedValueOnce(res(200, view(5)));
    const result = await save(spy);
    const [url, init] = spy.mock.calls[0];
    expect(url).toBe('/api/objects/Order__c/views/view-1');
    expect([init.method, init.headers['If-Match']]).toEqual(['PATCH', '"4"']);
    expect(result.current.status).toBe('saved');
  });

  it('on 412 re-GETs the view and retries once with the fresh version', async () => {
    const spy = vi
      .fn()
      .mockResolvedValueOnce(stale)
      .mockResolvedValueOnce(res(200, { items: [view(9)] }))
      .mockResolvedValueOnce(res(200, view(10)));
    const result = await save(spy);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(spy.mock.calls[1]).toEqual(['/api/objects/Order__c/views', expect.objectContaining({ method: 'GET' })]);
    const retry = spy.mock.calls[2][1];
    expect([retry.method, retry.headers['If-Match']]).toEqual(['PATCH', '"9"']);
    expect(result.current.status).toBe('saved');
    expect(result.current.errorMessage).toBeNull();
  });

  it('a second 412 shows the Spanish message and does not loop', async () => {
    const spy = vi
      .fn()
      .mockResolvedValueOnce(stale)
      .mockResolvedValueOnce(res(200, { items: [view(9)] }))
      .mockResolvedValueOnce(stale);
    const result = await save(spy);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(result.current.status).toBe('error');
    expect(result.current.errorMessage).toMatch(/otra persona cambió esta vista/i);
  });
});
