import { describe, it, expect, vi, beforeEach } from 'vitest';

const backServerFetch = vi.fn();

vi.mock('@/core/lib/backServerFetch', () => ({
  backServerFetch: (...args: unknown[]) => backServerFetch(...args),
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));

import { createRecord } from '@/custom/lib/customObjectsClient';

const CUSTOMER = '0190a000-0000-7000-8000-000000000001';
const PRODUCT = '0190a000-0000-7000-8000-000000000002';

beforeEach(() => {
  backServerFetch.mockReset();
  backServerFetch.mockResolvedValue({
    id: '0190a000-0000-7000-8000-000000000003',
    objectId: 'obj-order',
    data: { Name: 'Pedido X', customerId: CUSTOMER },
    items: [],
  });
});

describe('createRecord for an Order (Rust record endpoint)', () => {
  it('posts the form Name with customer, notes and lines, and returns the new id', async () => {
    const created = await createRecord({
      apiName: 'Order',
      data: {
        Name: 'Pedido X',
        customerId: CUSTOMER,
        notes: 'urgente',
        items: JSON.stringify([{ productId: PRODUCT, qty: 2 }]),
      },
    });

    expect(created.id).toBe('0190a000-0000-7000-8000-000000000003');
    expect(backServerFetch).toHaveBeenCalledTimes(1);
    const [path, init] = backServerFetch.mock.calls[0] as [string, { method: string; body: string }];
    expect(path).toBe('/objects/Order/records');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      data: { Name: 'Pedido X', customerId: CUSTOMER, notes: 'urgente' },
      items: [{ productId: PRODUCT, qty: 2 }],
    });
  });

  it('still posts without Name when the caller sends none (previous behavior)', async () => {
    await createRecord({
      apiName: 'Order',
      data: { customerId: CUSTOMER, items: [{ productId: PRODUCT, qty: 1 }] },
    });
    const [, init] = backServerFetch.mock.calls[0] as [string, { body: string }];
    expect(JSON.parse(init.body).data).toEqual({ customerId: CUSTOMER });
  });
});
