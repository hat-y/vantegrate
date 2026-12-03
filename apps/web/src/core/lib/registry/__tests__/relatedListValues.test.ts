import { describe, expect, it } from 'vitest';
import type { RecordEnvelope } from '@/custom/types/customObjects';
import {
  collectRecordFieldValues,
  formatLookupQtyLabel,
  lineQtyByLookupId,
  pruneEmptyRelatedColumns,
  readRecordField,
  relatedNameCell,
  scalarCellValue,
} from '../relatedListValues';
import type { RelatedListColumn } from '../relatedLists.types';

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

describe('pruneEmptyRelatedColumns', () => {
  const columns: RelatedListColumn[] = [
    { apiName: 'Name', label: 'Nombre', kind: 'text' },
    { apiName: 'status', label: 'Estado', kind: 'picklist' },
    { apiName: 'productId', label: 'Producto', kind: 'lookup' },
    { apiName: 'qty', label: 'Cantidad', kind: 'number' },
    { apiName: 'notes', label: 'Notas', kind: 'text' },
  ];

  it('drops columns that are empty on every row', () => {
    const items = [
      envelope({ Name: 'Pedido a', status: 'borrador' }),
      envelope({ Name: 'Pedido b', status: 'enviado', notes: 'ok' }),
    ];
    expect(
      pruneEmptyRelatedColumns(columns, items).map((c) => c.apiName),
    ).toEqual(['Name', 'status', 'notes']);
  });

  it('keeps Name even when the payload stored a different label key', () => {
    const items = [envelope({ nombre: 'Taladro' })];
    expect(
      pruneEmptyRelatedColumns(columns, items).map((c) => c.apiName),
    ).toEqual(['Name']);
  });

  it('keeps original columns when the list is empty', () => {
    expect(pruneEmptyRelatedColumns(columns, []).map((c) => c.apiName)).toEqual(
      columns.map((c) => c.apiName),
    );
  });

  it('keeps productId and qty when they live on items[] lines', () => {
    const items = [
      envelope({
        Name: 'Pedido a',
        status: 'borrador',
        items: [
          { productId: 'prod-a', qty: 2 },
          { productId: 'prod-b', qty: 1 },
        ],
      }),
    ];
    expect(
      pruneEmptyRelatedColumns(columns, items).map((c) => c.apiName),
    ).toEqual(['Name', 'status', 'productId', 'qty']);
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
