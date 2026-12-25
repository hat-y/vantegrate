// @vitest-environment node
// sellium-records S17: a number nobody wrote is not a zero, in any door of the screen.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/core/lib/customObjectsClient', () => ({ createRecord: vi.fn(), patchRecord: vi.fn() }));
vi.mock('@/core/lib/permissions/requireCapability', () => ({ requireCapability: vi.fn() }));

import { createRecord, patchRecord } from '@/core/lib/customObjectsClient';
import { requireCapability } from '@/core/lib/permissions/requireCapability';
import { submitEntityAction } from '../EntityForm.actions';
import { inlinePatchRecordAction } from '../InlineEdit.actions';

const NUMBERS = ['costCents', 'priceCents', 'stock', 'minStock'];

function form(mode: 'create' | 'edit', values: Record<string, string>): FormData {
  const data = new FormData();
  const meta = { objectKey: 'Product', slug: 'products', mode, recordId: 'p1', redirect: 'false' };
  for (const [name, value] of Object.entries(meta)) data.set(name, value);
  for (const [name, value] of Object.entries(values)) {
    data.set(`kind-${name}`, 'number');
    data.set(name, value);
  }
  return data;
}

const empty = Object.fromEntries(NUMBERS.map((name) => [name, '']));

beforeEach(() => {
  vi.clearAllMocks();
  const grants = ['products:create', 'products:edit', ...NUMBERS.map((n) => `products.${n}:edit`)];
  vi.mocked(requireCapability).mockResolvedValue({ profile: 'x', grants } as never);
  vi.mocked(createRecord).mockResolvedValue({ id: 'p1' } as never);
  vi.mocked(patchRecord).mockResolvedValue({ id: 'p1', data: {} } as never);
});

describe('a number left empty', () => {
  it('is not sent on create, so the server default (stock 0) applies and the rest stays empty', async () => {
    await submitEntityAction({ kind: 'idle' }, form('create', { ...empty, priceCents: '  ' }));
    expect(vi.mocked(createRecord).mock.calls[0][0].data).toEqual({});
  });

  it('keeps a typed zero on create', async () => {
    await submitEntityAction({ kind: 'idle' }, form('create', { ...empty, costCents: '0' }));
    expect(vi.mocked(createRecord).mock.calls[0][0].data).toEqual({ costCents: 0 });
  });

  it('is saved as null on edit, and a typed zero stays', async () => {
    await submitEntityAction({ kind: 'idle' }, form('edit', { costCents: '', priceCents: '0' }));
    expect(vi.mocked(patchRecord).mock.calls[0][0].data).toEqual({ costCents: null, priceCents: 0 });
  });

  it.each([undefined, ''])('is saved as null from the record page (%#)', async (value) => {
    const result = await inlinePatchRecordAction({
      apiName: 'Product',
      recordId: 'p1',
      fieldApiName: 'costCents',
      value,
      fieldKind: 'number',
    });
    expect(result).toEqual({ kind: 'ok', nextValue: null });
    expect(vi.mocked(patchRecord).mock.calls[0][0].data).toEqual({ costCents: null });
  });
});
