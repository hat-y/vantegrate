import { describe, expect, it } from 'vitest';
import type { RecordEnvelope } from '@/core/types/customObjects';
import {
  collectRecordFieldValues,
  formatLookupQtyLabel,
  lineQtyByLookupId,
  readRecordField,
  relatedNameCell,
  scalarCellValue,
} from '../relatedListValues';

function envelope(data: Record<string, unknown>, id = 'rec-1'): RecordEnvelope {
  return {
    id,
    objectId: 'obj-1',
    data,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    createdBy: '',
    lastModifiedBy: '',
  };
}

describe('readRecordField', () => {
  it('matches keys case-insensitively', () => {
    const record = envelope({ name: 'Taladro' });
    expect(readRecordField(record, 'Name')).toBe('Taladro');
  });

  it('tolerates a missing data bag from list hydration', () => {
    expect(collectRecordFieldValues({}, 'productId')).toEqual([]);
    expect(collectRecordFieldValues({ data: null }, 'productId')).toEqual([]);
  });
});

describe('relatedNameCell', () => {
  it('falls back to a label-ish key then the record id', () => {
    expect(relatedNameCell(envelope({ Name: '  Pedido  ' }), 'Name')).toBe(
      'Pedido',
    );
    expect(relatedNameCell(envelope({ title: 'Acme' }), 'Name')).toBe('Acme');
    expect(relatedNameCell(envelope({}), 'Name')).toBe('rec-1');
  });
});

describe('collectRecordFieldValues', () => {
  it('reads lookup ids from items[] when the top-level FK is absent', () => {
    const record = envelope({
      Name: 'Pedido a',
      items: [
        { productId: 'prod-a', qty: 2 },
        { productId: 'prod-b', qty: 1 },
      ],
    });
    expect(collectRecordFieldValues(record, 'productId')).toEqual([
      'prod-a',
      'prod-b',
    ]);
    expect(scalarCellValue(record, 'qty', 'number')).toBe(3);
    expect(lineQtyByLookupId(record)).toEqual({
      'prod-a': 2,
      'prod-b': 1,
    });
    expect(formatLookupQtyLabel('Taladro', 2)).toBe('Taladro ×2');
  });

  it('sums duplicate line qtys instead of collapsing them', () => {
    const record = envelope({
      items: [
        { productId: 'prod-a', qty: 2 },
        { productId: 'prod-a', qty: 2 },
      ],
    });
    expect(scalarCellValue(record, 'qty', 'number')).toBe(4);
    expect(lineQtyByLookupId(record)).toEqual({ 'prod-a': 4 });
  });

  it('keeps a scoped top-level qty (Producto → Pedidos)', () => {
    const record = envelope({
      productId: 'prod-b',
      qty: 1,
      items: [
        { productId: 'prod-a', qty: 2 },
        { productId: 'prod-b', qty: 1 },
      ],
    });
    expect(scalarCellValue(record, 'qty', 'number')).toBe(1);
    expect(lineQtyByLookupId(record)).toEqual({ 'prod-b': 1 });
  });
});
