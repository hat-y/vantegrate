// @vitest-environment jsdom
// What saving a view stores (the address over the view), and that only a call to `save` writes.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useViewPreferences } from '../useViewPreferences';
import { viewContent, viewDifferences } from '@/core/lib/listView';

const none = { columns: false, filters: false, sort: false, pageSize: false };
const content = (query: string, defaults = ['Name']) => viewContent(new URLSearchParams(query), defaults);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('what saving stores', () => {
  it('writes the filters with the operators of the views API, as a tree', () => {
    expect(content('filter[Name__like]=%25acme%25&filter[status]=activo&filter[priceCents__between]=10,20').filters).toEqual({
      logic: 'and',
      clauses: [
        { field: 'Name', operator: 'like', value: '%acme%' },
        { field: 'status', operator: 'eq', value: 'activo' },
        { field: 'priceCents', operator: 'between', value: ['10', '20'] },
      ],
    });
  });

  it('keeps a filter logic as a nested tree', () => {
    expect(
      content('filter[status]=activo&filter[Name__like]=%25a%25&filter[email__null]=true&filterLogic=AND(1,OR(2,3))').filters,
    ).toEqual({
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

  it('keeps no search, page or default flag, and always the name first', () => {
    const stored = content('q=acme&page=3&fields=Amount,Status&limit=500');
    expect(stored).toEqual({
      columns: ['Name', 'Amount', 'Status'],
      filters: { logic: 'and', clauses: [] },
      sort: [],
      page_size: 100,
    });
  });

  it('keeps the columns on screen when the address names none', () => {
    expect(content('sort=-total', ['Name', 'status']).columns).toEqual(['Name', 'status']);
  });
});

describe('what differs from a list without a view', () => {
  const differs = (query: string) => viewDifferences(new URLSearchParams(query), null, ['Name', 'status']);

  it('is nothing for a bare list, a search, a page or the usual size', () => {
    for (const query of ['', 'q=acme', 'page=2&limit=20', 'fields=Name,status']) {
      expect(differs(query), query).toEqual(none);
    }
  });

  it('is each part a person changed', () => {
    expect(differs('fields=Name')).toEqual({ ...none, columns: true });
    expect(differs('filter[Email__like]=x')).toEqual({ ...none, filters: true });
    expect(differs('sort=Name')).toEqual({ ...none, sort: true });
    expect(differs('limit=50')).toEqual({ ...none, pageSize: true });
  });
});

describe('useViewPreferences', () => {
  it('writes nothing until asked', () => {
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    const { result } = renderHook(() => useViewPreferences('Order', null));
    expect(result.current.status).toBe('idle');
    expect(spy).not.toHaveBeenCalled();
  });

  it('at the limit of views, the one changed last becomes the saved one', async () => {
    const answer = (status: number, body: unknown) => ({
      ok: status < 300,
      status,
      text: async () => JSON.stringify(body),
      json: async () => body,
    });
    const spy = vi
      .fn()
      .mockResolvedValueOnce(answer(409, { code: 'VIEW_LIMIT_REACHED' }))
      .mockResolvedValueOnce(answer(200, { items: [{ id: 'last', version: 7 }] }))
      .mockResolvedValueOnce(answer(200, {}));
    vi.stubGlobal('fetch', spy);
    const { result } = renderHook(() => useViewPreferences('Order', null));
    await act(async () => {
      await result.current.save(content('sort=Name'), { ...none, sort: true });
    });
    const [url, init] = spy.mock.calls[2];
    expect([url, init.method, init.headers['If-Match']]).toEqual(['/api/objects/Order/views/last', 'PATCH', '"7"']);
    expect(JSON.parse(init.body)).toMatchObject({ is_default: true, saved_by_person: true, columns: ['Name'] });
    expect(result.current.status).toBe('saved');
  });

  it('says why it was refused, in words for a person', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 403, text: async () => '{"code":"FORBIDDEN"}' }),
    );
    const { result } = renderHook(() => useViewPreferences('Order', null));
    let saved = true;
    await act(async () => {
      saved = await result.current.save(content(''), none);
    });
    expect(saved).toBe(false);
    expect(result.current.status).toBe('error');
    expect(result.current.errorMessage).toBe('No tenés permisos para realizar esta acción.');
  });
});
