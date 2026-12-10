// @vitest-environment node
//
// listSqlOrders sends `productId` to the Order list filter (D64) instead of refusing it; only
// backendFetch (network edge) and the session cookie are faked.

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: 'jwt' }) }),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
const backendFetch = vi.fn();
vi.mock('@/core/lib/backend/backendFetch', () => ({
  backendFetch: (...args: unknown[]) => backendFetch(...args),
}));

const { listSqlOrders } = await import('../sqlOrders');

const PRODUCT = '0192f0aa-0000-7000-8000-0000000000a1';
const CUSTOMER = '0192f0aa-0000-7000-8000-0000000000c1';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
const path = () => (backendFetch.mock.calls[0] as [unknown, string])[1];
const query = () => new URL(path(), 'http://x').searchParams;

beforeEach(() => {
  backendFetch.mockReset();
  backendFetch.mockResolvedValue(json({ items: [], total: 0, page: 1, pageSize: 20 }));
});

describe('listSqlOrders productId', () => {
  it('sends productId to the Order records list (offset) and keeps the paging params', async () => {
    const res = await listSqlOrders({ page: 2, pageSize: 20, legacy: 'offset', productId: PRODUCT });
    expect(path()).toMatch(/^\/api\/v1\/objects\/Order\/records\?/);
    const q = query();
    expect(q.get('productId')).toBe(PRODUCT);
    expect(q.get('legacy')).toBe('offset');
    expect(q.get('page')).toBe('2');
    expect(q.get('pageSize')).toBe('20');
    expect([...q.keys()].some((k) => k.startsWith('filter['))).toBe(false);
    expect(res).toMatchObject({ items: [], total: 0 });
  });

  it('combines with the customer filter and works in cursor mode', async () => {
    await listSqlOrders({ limit: 10, cursor: 'abc', productId: PRODUCT, customerId: CUSTOMER });
    const q = query();
    expect(q.get('productId')).toBe(PRODUCT);
    expect(q.get('filter[customerId]')).toBe(CUSTOMER);
    expect(q.get('limit')).toBe('10');
    expect(q.get('cursor')).toBe('abc');
  });

  it('does not send productId when absent', async () => {
    await listSqlOrders({ page: 1, pageSize: 20, legacy: 'offset', customerId: CUSTOMER });
    expect(query().has('productId')).toBe(false);
  });
});
