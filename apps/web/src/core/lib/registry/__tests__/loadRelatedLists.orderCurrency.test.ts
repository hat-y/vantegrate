// @vitest-environment node
// T23: the lines of an order arrive with their currency and the totals of the server.
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: 'jwt' }) }) }));
const backendFetch = vi.fn();
vi.mock('@/core/lib/backend/backendFetch', () => ({ backendFetch: (...args: unknown[]) => backendFetch(...args) }));

const { loadRelatedListsForRecord } = await import('@/core/lib/registry/loadRelatedLists');

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const obj = (apiName: string) => ({ id: apiName, apiName, label: apiName, pluralLabel: apiName, isActive: true, isSystem: true });
const TOTALS = [
  { currency: 'ARS', totalCents: 100 },
  { currency: 'USD', totalCents: 200 },
];

describe('order lines', () => {
  it('keep the currency of each line and one total per currency', async () => {
    backendFetch.mockImplementation(async (_source: unknown, path: string) => {
      const url = new URL(path, 'http://x');
      if (url.pathname === '/api/v1/objects') return json({ items: [obj('Order'), obj('Product')], total: 2, page: 1, pageSize: 100 });
      if (url.pathname.endsWith('/schema')) {
        return json({ object: obj(url.pathname.split('/').at(-2)!), fields: { items: [], total: 0 } });
      }
      if (url.pathname === '/api/v1/objects/Order/records/o1') {
        return json({
          id: 'o1',
          data: {},
          createdAt: '',
          updatedAt: '',
          totals: TOTALS,
          items: [
            { id: 'l1', productId: 'p1', qty: 1, unitPriceCents: 100, lineTotalCents: 100, currency: 'ARS' },
            { id: 'l2', productId: 'p2', qty: 1, unitPriceCents: 200, lineTotalCents: 200, currency: 'USD' },
          ],
        });
      }
      return json({ items: [{ id: 'p1', data: { Name: 'Yerba', priceCents: 100, currency: 'ARS' } }, { id: 'p2', data: { Name: 'Termo' } }] });
    });

    const lists = await loadRelatedListsForRecord('Order', 'o1');
    const lines = lists.find((l) => l.definition.kind === 'order-items')!;
    expect(lines.items.map((i) => i.data.currency)).toEqual(['ARS', 'USD']);
    expect(lines.totals).toEqual(TOTALS);
    expect(lines.lookupOptions?.productId?.[0]).toEqual({ value: 'p1', label: 'Yerba', priceCents: 100, currency: 'ARS' });
  });
});
