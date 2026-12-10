// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/custom/lib/customObjectsClient', () => ({
  createRecord: vi.fn(),
  patchRecord: vi.fn(),
}));
vi.mock('@/custom/lib/permissions/requireCapability', () => ({
  requireCapability: vi.fn(),
}));

import { createRecord } from '@/custom/lib/customObjectsClient';
import { requireCapability } from '@/custom/lib/permissions/requireCapability';
import { submitEntityAction } from '@/core/components/entity/EntityForm.actions';

// Field-level grants exist for orders → FLS is active.
const GRANTS = ['orders:create', 'orders.customerId:edit', 'orders.status:read'];

function orderForm(extra: Record<string, string>): FormData {
  const fd = new FormData();
  fd.set('objectKey', 'Order');
  fd.set('mode', 'create');
  fd.set('slug', 'orders');
  fd.set('redirect', 'false');
  fd.set('kind-customerId', 'lookup');
  fd.set('kind-secret', 'text');
  fd.set('customerId', 'cust-1');
  for (const [k, v] of Object.entries(extra)) fd.set(k, v);
  return fd;
}

describe('submitEntityAction field-level security', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireCapability).mockResolvedValue({ profile: 'x', grants: GRANTS } as never);
    vi.mocked(createRecord).mockResolvedValue({ id: 'o-1' } as never);
  });

  it('does not run FLS over the Order `items` line payload (not an object field)', async () => {
    const items = JSON.stringify([{ productId: 'p-1', quantity: 2 }]);
    const result = await submitEntityAction({ kind: 'idle' }, orderForm({ items }));
    expect(result.kind).not.toBe('error');
    expect(createRecord).toHaveBeenCalledWith({
      apiName: 'Order',
      data: { customerId: 'cust-1', items },
    });
  });

  it('still refuses a real field without an edit grant, even with items present', async () => {
    const items = JSON.stringify([{ productId: 'p-1', quantity: 2 }]);
    const result = await submitEntityAction(
      { kind: 'idle' },
      orderForm({ items, secret: 'x' }),
    );
    expect(result).toMatchObject({
      kind: 'error',
      issues: [{ path: 'secret' }],
    });
    expect(createRecord).not.toHaveBeenCalled();
  });

  it('still applies FLS to `items` on objects other than Order', async () => {
    const fd = orderForm({ items: '[]' });
    fd.set('objectKey', 'Other');
    vi.mocked(requireCapability).mockResolvedValue({
      profile: 'x',
      grants: ['other:create', 'other.customerId:edit'],
    } as never);
    const result = await submitEntityAction({ kind: 'idle' }, fd);
    expect(result).toMatchObject({ kind: 'error', issues: [{ path: 'items' }] });
    expect(createRecord).not.toHaveBeenCalled();
  });
});
