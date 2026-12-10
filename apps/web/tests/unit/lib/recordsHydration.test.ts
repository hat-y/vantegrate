// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { hydrateRecords } from '@/custom/lib/recordsHydration';
import type {
  FieldDefinition,
  ObjectDefinition,
  RecordEnvelope,
} from '@/core/types/customObjects';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const definition: ObjectDefinition = {
  id: 'obj-1',
  apiName: 'Customer',
  isSystem: true,
  label: 'Customer',
  pluralLabel: 'Customers',
  description: undefined,
  isActive: true,
  version: 1,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
  permissionResource: "customer",
  owd: "private",
};

function makeField(overrides: Partial<FieldDefinition> = {}): FieldDefinition {
  return {
    id: 'f-1',
    objectId: 'obj-1',
    apiName: 'Name',
    label: 'Nombre',
    kind: 'text',
    required: true,
    isUnique: false,
    defaultValue: null,
    config: {},
    isIndexed: false,
    isActive: true,
    displayOrder: 1,
    version: 1,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeRecord(
  overrides: Partial<RecordEnvelope<{ Name: string }>> = {},
): RecordEnvelope<{ Name: string }> {
  return {
    id: 'rec-1',
    objectId: 'obj-1',
    data: { Name: 'ACME' },
    createdAt: '2024-06-01T10:00:00.000Z',
    updatedAt: '2024-07-01T10:00:00.000Z',
    deletedAt: null,
    createdBy: 'user-1',
    lastModifiedBy: 'user-2',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('hydrateRecords', () => {
  it('orders columns by displayOrder ascending', () => {
    const fields: FieldDefinition[] = [
      makeField({ id: 'f-a', apiName: 'A', displayOrder: 3 }),
      makeField({ id: 'f-b', apiName: 'B', displayOrder: 1 }),
      makeField({ id: 'f-c', apiName: 'C', displayOrder: 2 }),
    ];
    const { columns } = hydrateRecords(definition, fields, []);
    expect(columns.map((c) => c.apiName)).toEqual(['B', 'C', 'A']);
  });

  it('breaks displayOrder ties by apiName lexicographically', () => {
    const fields: FieldDefinition[] = [
      makeField({ id: 'f-x', apiName: 'zebra', displayOrder: 1 }),
      makeField({ id: 'f-y', apiName: 'alpha', displayOrder: 1 }),
    ];
    const { columns } = hydrateRecords(definition, fields, []);
    expect(columns.map((c) => c.apiName)).toEqual(['alpha', 'zebra']);
  });

  it('excludes inactive fields from columns', () => {
    const fields: FieldDefinition[] = [
      makeField({ id: 'f-a', apiName: 'active', isActive: true, displayOrder: 1 }),
      makeField({ id: 'f-b', apiName: 'inactive', isActive: false, displayOrder: 2 }),
    ];
    const { columns } = hydrateRecords(definition, fields, []);
    expect(columns).toHaveLength(1);
    expect(columns[0].apiName).toBe('active');
  });

  it('lifts system columns from the envelope', () => {
    const fields: FieldDefinition[] = [makeField()];
    const records = [
      makeRecord({
        id: 'rec-42',
        objectId: 'obj-42',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-02-01T00:00:00.000Z',
        deletedAt: '2024-03-01T00:00:00.000Z',
        createdBy: 'creator-1',
        lastModifiedBy: 'modifier-1',
      }),
    ];
    const { rows } = hydrateRecords(definition, fields, records);
    expect(rows[0].id).toBe('rec-42');
    expect(rows[0].objectId).toBe('obj-42');
    expect(rows[0].system.createdAt).toBe('2024-01-01T00:00:00.000Z');
    expect(rows[0].system.updatedAt).toBe('2024-02-01T00:00:00.000Z');
    expect(rows[0].system.deletedAt).toBe('2024-03-01T00:00:00.000Z');
    expect(rows[0].system.createdBy).toBe('creator-1');
    expect(rows[0].system.lastModifiedBy).toBe('modifier-1');
  });

  it('returns empty rows when records is empty, columns still reflect fields', () => {
    const fields: FieldDefinition[] = [
      makeField({ apiName: 'Name', displayOrder: 1 }),
      makeField({ id: 'f-2', apiName: 'email', displayOrder: 2 }),
    ];
    const { columns, rows } = hydrateRecords(definition, fields, []);
    expect(rows).toHaveLength(0);
    expect(columns).toHaveLength(2);
  });

  it('derives currency render hint for priceCents field', () => {
    const fields: FieldDefinition[] = [
      makeField({ apiName: 'priceCents', kind: 'number', displayOrder: 1 }),
    ];
    const { columns } = hydrateRecords(definition, fields, []);
    expect(columns[0].renderHint).toBe('currency');
  });

  it('derives badge render hint for stock field', () => {
    const fields: FieldDefinition[] = [
      makeField({ apiName: 'stock', kind: 'number', displayOrder: 1 }),
    ];
    const { columns } = hydrateRecords(definition, fields, []);
    expect(columns[0].renderHint).toBe('badge');
  });

  it('derives badge render hint for text status field', () => {
    const fields: FieldDefinition[] = [
      makeField({ apiName: 'status', kind: 'text', displayOrder: 1 }),
    ];
    const { columns } = hydrateRecords(definition, fields, []);
    expect(columns[0].renderHint).toBe('badge');
  });

  it('derives picklist render hint for picklist kind', () => {
    const fields: FieldDefinition[] = [
      makeField({ apiName: 'category', kind: 'picklist', displayOrder: 1 }),
    ];
    const { columns } = hydrateRecords(definition, fields, []);
    expect(columns[0].renderHint).toBe('picklist');
  });

  it('derives boolean render hint for boolean kind', () => {
    const fields: FieldDefinition[] = [
      makeField({ apiName: 'isActive', kind: 'boolean', displayOrder: 1 }),
    ];
    const { columns } = hydrateRecords(definition, fields, []);
    expect(columns[0].renderHint).toBe('boolean');
  });

  it('derives image render hint for image kind', () => {
    const fields: FieldDefinition[] = [
      makeField({ apiName: 'photoUrl', kind: 'image', displayOrder: 1 }),
    ];
    const { columns } = hydrateRecords(definition, fields, []);
    expect(columns[0].renderHint).toBe('image');
  });

  it('derives link render hint for link kind', () => {
    const fields: FieldDefinition[] = [
      makeField({ apiName: 'website', kind: 'link', displayOrder: 1 }),
    ];
    const { columns } = hydrateRecords(definition, fields, []);
    expect(columns[0].renderHint).toBe('link');
  });

  it('keeps data keys as base apiName (no __c leak)', () => {
    const fields: FieldDefinition[] = [makeField()];
    const records = [
      makeRecord({ data: { Name: 'ACME', email: 'a@b.c' } as { Name: string } }),
    ];
    const { rows } = hydrateRecords(definition, fields, records);
    expect(rows[0].data).toEqual({ Name: 'ACME', email: 'a@b.c' });
  });
});
