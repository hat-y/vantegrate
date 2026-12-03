// @vitest-environment node
// ---------------------------------------------------------------------------
// objectLabels.test.ts — OBJ-POLISH-ARCH-003.
//
// `resolveObjectLabelInfo` reads the schema catalog (one HTTP GET /objects) and
// resolves an apiName to its `{label, pluralLabel}` pair. The function uses
// React's `cache()` to dedupe within a single request render so this test file
// resets the module cache between tests (otherwise cached `[]` from an earlier
// failing fetch would shadow the mocked one).
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const backServerFetch = vi.fn();

vi.mock('@/core/lib/backServerFetch', () => ({
  backServerFetch: (...args: unknown[]) => backServerFetch(...args),
}));

const importFresh = async () => {
  vi.resetModules();
  return import('../objectLabels');
};

afterEach(() => {
  backServerFetch.mockReset();
});

describe('resolveObjectLabelInfo', () => {
  beforeEach(() => {
    backServerFetch.mockReset();
  });

  it('returns {label, pluralLabel} for a known apiName (case-insensitive)', async () => {
    backServerFetch.mockResolvedValueOnce({
      items: [
        { apiName: 'Order', label: 'Pedido', pluralLabel: 'Pedidos' },
        { apiName: 'Customer', label: 'Cliente', pluralLabel: 'Clientes' },
      ],
    });
    const { resolveObjectLabelInfo } = await importFresh();

    expect(await resolveObjectLabelInfo('order')).toEqual({
      label: 'Pedido',
      pluralLabel: 'Pedidos',
    });
    expect(backServerFetch).toHaveBeenCalledWith('/objects');
  });

  it('returns {} for an unknown apiName (no throw)', async () => {
    backServerFetch.mockResolvedValueOnce({
      items: [{ apiName: 'Order', label: 'Pedido', pluralLabel: 'Pedidos' }],
    });
    const { resolveObjectLabelInfo } = await importFresh();

    expect(await resolveObjectLabelInfo('Invoice')).toEqual({});
  });

  it('trims whitespace and lowercases before matching', async () => {
    backServerFetch.mockResolvedValueOnce({
      items: [{ apiName: 'Product', label: 'Producto', pluralLabel: 'Productos' }],
    });
    const { resolveObjectLabelInfo } = await importFresh();

    expect(await resolveObjectLabelInfo('  PRODUCT  ')).toEqual({
      label: 'Producto',
      pluralLabel: 'Productos',
    });
  });

  it('accepts a bare array (not just {items}) as the payload', async () => {
    backServerFetch.mockResolvedValueOnce([
      { apiName: 'Order', label: 'Pedido', pluralLabel: 'Pedidos' },
    ]);
    const { resolveObjectLabelInfo } = await importFresh();

    expect(await resolveObjectLabelInfo('Order')).toEqual({
      label: 'Pedido',
      pluralLabel: 'Pedidos',
    });
  });

  it('returns {} when the payload is neither array nor {items: [...]}', async () => {
    backServerFetch.mockResolvedValueOnce({ unexpected: true });
    const { resolveObjectLabelInfo } = await importFresh();

    expect(await resolveObjectLabelInfo('Order')).toEqual({});
  });

  it('returns {} when backServerFetch throws (defensive — chrome must not crash)', async () => {
    backServerFetch.mockRejectedValueOnce(new Error('upstream down'));
    const { resolveObjectLabelInfo } = await importFresh();

    expect(await resolveObjectLabelInfo('Order')).toEqual({});
  });

  it('returns {} when the payload is null/undefined', async () => {
    backServerFetch.mockResolvedValueOnce(null);
    const { resolveObjectLabelInfo } = await importFresh();

    expect(await resolveObjectLabelInfo('Order')).toEqual({});
  });

  it('returns only the matched record, not the whole catalog', async () => {
    backServerFetch.mockResolvedValueOnce({
      items: [
        { apiName: 'Order', label: 'Pedido', pluralLabel: 'Pedidos' },
        { apiName: 'Customer', label: 'Cliente', pluralLabel: 'Clientes' },
        { apiName: 'Product', label: 'Producto', pluralLabel: 'Productos' },
      ],
    });
    const { resolveObjectLabelInfo } = await importFresh();

    expect(await resolveObjectLabelInfo('Customer')).toEqual({
      label: 'Cliente',
      pluralLabel: 'Clientes',
    });
  });
});
