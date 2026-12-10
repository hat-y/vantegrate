// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// useViewPreferences against the Rust views contract: quoted-version If-Match,
// 412 -> re-GET + one retry, second 412 -> Spanish message (no loop), 409
// VIEW_LIMIT_REACHED -> Spanish limit message. fetch is faked with
// typeshare-shaped ViewDto payloads.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ViewDto } from '@vantegrate/api-types';

const { mockSearchParams } = vi.hoisted(() => ({
  mockSearchParams: { current: new URLSearchParams('') },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => mockSearchParams.current,
  usePathname: () => '/x',
}));

import { useViewPreferences } from '../useViewPreferences';

function viewDto(overrides: Partial<ViewDto> = {}): ViewDto {
  return {
    id: 'view-1',
    userId: 'u',
    objectApiName: 'Order__c',
    columns: ['Name'],
    filters: { logic: 'and', clauses: [] },
    sort: [],
    density: 'comfortable',
    pageSize: 20,
    isDefault: true,
    version: 1,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
    ...overrides,
  };
}

function res(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
}

const problem = (status: number, code: string, message = 'x') =>
  res(status, { code, message, status });

function setup(initial: { id: string | null; version: number | null }) {
  return renderHook(() =>
    useViewPreferences({
      apiName: 'Order__c',
      initialViewId: initial.id,
      initialViewVersion: initial.version,
    }),
  );
}

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(800);
  });
}

describe('useViewPreferences (Rust views)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockSearchParams.current = new URLSearchParams('fields=Name,Status');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('PATCHes with the quoted version and keeps the new version', async () => {
    const fetchSpy = vi.fn().mockResolvedValueOnce(res(200, viewDto({ version: 5 })));
    global.fetch = fetchSpy;
    const { result } = setup({ id: 'view-1', version: 4 });
    await flush();
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(String(url)).toBe('/api/objects/Order__c/views/view-1');
    expect((init as RequestInit).method).toBe('PATCH');
    expect(((init as RequestInit).headers as Record<string, string>)['If-Match']).toBe('"4"');
    expect(result.current.viewVersion).toBe(5);
    expect(result.current.status).toBe('saved');
  });

  it('on 412 re-GETs the view and retries once with the fresh version', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(problem(412, 'PRECONDITION_FAILED'))
      .mockResolvedValueOnce(res(200, { items: [viewDto({ version: 9 })] }))
      .mockResolvedValueOnce(res(200, viewDto({ version: 10 })));
    global.fetch = fetchSpy;
    const { result } = setup({ id: 'view-1', version: 4 });
    await flush();
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    const [getUrl, getInit] = fetchSpy.mock.calls[1]!;
    expect(String(getUrl)).toBe('/api/objects/Order__c/views');
    expect((getInit as RequestInit).method).toBe('GET');
    const retry = fetchSpy.mock.calls[2]![1] as RequestInit;
    expect(retry.method).toBe('PATCH');
    expect((retry.headers as Record<string, string>)['If-Match']).toBe('"9"');
    expect(result.current.status).toBe('saved');
    expect(result.current.viewVersion).toBe(10);
    expect(result.current.errorMessage).toBeNull();
  });

  it('a second 412 shows the Spanish message and does not loop', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(problem(412, 'PRECONDITION_FAILED'))
      .mockResolvedValueOnce(res(200, { items: [viewDto({ version: 9 })] }))
      .mockResolvedValueOnce(problem(412, 'PRECONDITION_FAILED'));
    global.fetch = fetchSpy;
    const { result } = setup({ id: 'view-1', version: 4 });
    await flush();
    await flush();
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(result.current.status).toBe('error');
    expect(result.current.errorMessage).toMatch(/otra persona cambió esta vista/i);
  });

  it('409 VIEW_LIMIT_REACHED on create shows the Spanish limit message', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValue(problem(409, 'VIEW_LIMIT_REACHED', 'View limit reached'));
    global.fetch = fetchSpy;
    const { result } = setup({ id: null, version: null });
    await flush();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect((fetchSpy.mock.calls[0]![1] as RequestInit).method).toBe('POST');
    expect(result.current.status).toBe('error');
    expect(result.current.errorMessage).toMatch(/límite de 100 vistas/i);
  });

  it('POST body sends the filters as the Rust tree even for implicit AND', async () => {
    mockSearchParams.current = new URLSearchParams(
      'filter[Name__like]=%25a%25&filter[Status]=open',
    );
    const fetchSpy = vi.fn().mockResolvedValueOnce(res(201, viewDto()));
    global.fetch = fetchSpy;
    setup({ id: null, version: null });
    await flush();
    const body = JSON.parse(String((fetchSpy.mock.calls[0]![1] as RequestInit).body));
    expect(body.filters).toEqual({
      logic: 'and',
      clauses: [
        { field: 'Name', operator: 'like', value: '%a%' },
        { field: 'Status', operator: 'eq', value: 'open' },
      ],
    });
  });
});
