// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/core/lib/customObjectsClient', () => ({
  createRecord: vi.fn(),
  patchRecord: vi.fn(),
}));
vi.mock('@/core/lib/permissions/requireCapability', () => ({
  requireCapability: vi.fn(),
}));

import { createRecord } from '@/core/lib/customObjectsClient';
import { requireCapability } from '@/core/lib/permissions/requireCapability';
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

  it('refuses every field when the object has no field grants (fail-closed like the server)', async () => {
    vi.mocked(requireCapability).mockResolvedValue({
      profile: 'x',
      grants: ['orders:create'],
    } as never);
    const result = await submitEntityAction({ kind: 'idle' }, orderForm({}));
    expect(result).toMatchObject({ kind: 'error', issues: [{ path: 'customerId' }] });
    expect(createRecord).not.toHaveBeenCalled();
  });

  it('refuses a create when a required field without default is not editable, even if not typed', async () => {
    const required = {
      apiName: 'region',
      label: 'Región',
      kind: 'text',
      required: true,
      defaultValue: null,
    } as never;
    const result = await submitEntityAction({ kind: 'idle' }, orderForm({}), [required]);
    // Never named by its key: the person may not even know the field exists.
    expect(result).toEqual({
      kind: 'error',
      error: 'Este registro necesita un dato que no tenés permiso para completar. Pedile a un administrador que te lo habilite.',
    });
    expect(createRecord).not.toHaveBeenCalled();
  });

  it('does not ask edit on a required field that has a default', async () => {
    const defaulted = {
      apiName: 'region',
      label: 'Región',
      kind: 'text',
      required: true,
      defaultValue: 'AR',
    } as never;
    const result = await submitEntityAction({ kind: 'idle' }, orderForm({}), [defaulted]);
    expect(result.kind).not.toBe('error');
    expect(createRecord).toHaveBeenCalled();
  });

  it('on edit, a read-only field is refused', async () => {
    vi.mocked(requireCapability).mockResolvedValue({
      profile: 'x',
      grants: ['orders:edit', 'orders.customerId:read'],
    } as never);
    const fd = orderForm({});
    fd.set('mode', 'edit');
    fd.set('recordId', 'o-1');
    const result = await submitEntityAction({ kind: 'idle' }, fd);
    expect(result).toMatchObject({ kind: 'error', issues: [{ path: 'customerId' }] });
  });
});
