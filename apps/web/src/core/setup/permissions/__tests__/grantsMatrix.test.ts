import { describe, expect, it } from 'vitest';
import {
  combineMatrices,
  emptyFieldMatrix,
  emptyMatrix,
  fieldMatrixToGrants,
  grantsToFieldMatrix,
  grantsToMatrix,
  isSetFullyApplied,
  matrixToGrants,
  seedFieldMatrixFromObjectChange,
  seedUncheckedFieldsFromObject,
} from '../grantsMatrix';
import { FALLBACK_OBJECT_CATALOG } from '../objectCatalog';

const FALLBACK_FIELDS = [
  {
    resource: 'customers',
    objectLabel: 'Customer',
    fieldApiName: 'name',
    fieldLabel: 'Name',
  },
  {
    resource: 'customers',
    objectLabel: 'Customer',
    fieldApiName: 'email',
    fieldLabel: 'Email',
  },
  {
    resource: 'products',
    objectLabel: 'Product',
    fieldApiName: 'sku',
    fieldLabel: 'SKU',
  },
  {
    resource: 'orders',
    objectLabel: 'Order',
    fieldApiName: 'status',
    fieldLabel: 'Status',
  },
];

describe('grantsMatrix', () => {
  it('reads the exact Rust object grants into the matrix', () => {
    const rows = grantsToMatrix(
      [
        'customers:read',
        'customers:create',
        'customers:edit',
        'customers:delete',
        'customers:view_all',
        'customers:modify_all',
        'orders:read',
      ],
      FALLBACK_OBJECT_CATALOG,
    );
    expect(rows.find((r) => r.resource === 'customers')).toMatchObject({
      canRead: true,
      canCreate: true,
      canEdit: true,
      canDelete: true,
      canViewAll: true,
      canModifyAll: true,
    });
    expect(rows.find((r) => r.resource === 'orders')).toMatchObject({
      canRead: true,
      canCreate: false,
      canEdit: false,
      canDelete: false,
      canViewAll: false,
      canModifyAll: false,
    });
    expect(rows.find((r) => r.resource === 'products')).toMatchObject({
      canRead: false,
      canCreate: false,
      canEdit: false,
    });
  });

  it('keeps create and edit independent', () => {
    const rows = grantsToMatrix(
      ['customers:read', 'customers:create'],
      FALLBACK_OBJECT_CATALOG,
    );
    expect(rows.find((r) => r.resource === 'customers')).toMatchObject({
      canCreate: true,
      canEdit: false,
    });
  });

  it('reads a legacy :write input as create + edit', () => {
    const rows = grantsToMatrix(['customers:write'], FALLBACK_OBJECT_CATALOG);
    expect(rows.find((r) => r.resource === 'customers')).toMatchObject({
      canCreate: true,
      canEdit: true,
    });
  });

  it('emits one exact key per checked action and never :write', () => {
    const rows = emptyMatrix().map((row) =>
      row.resource === 'customers'
        ? {
            ...row,
            canRead: true,
            canCreate: true,
            canEdit: true,
            canDelete: true,
            canViewAll: true,
            canModifyAll: true,
          }
        : row,
    );
    expect(matrixToGrants(rows)).toEqual([
      'customers:create',
      'customers:delete',
      'customers:edit',
      'customers:modify_all',
      'customers:read',
      'customers:view_all',
    ]);
  });

  it('emits only create when only Crear is checked', () => {
    const rows = emptyMatrix().map((row) =>
      row.resource === 'customers' ? { ...row, canCreate: true } : row,
    );
    expect(matrixToGrants(rows)).toEqual(['customers:create']);
  });

  it('does not emit other keys when only Eliminar is checked', () => {
    const rows = emptyMatrix().map((row) =>
      row.resource === 'customers' ? { ...row, canDelete: true } : row,
    );
    expect(matrixToGrants(rows)).toEqual(['customers:delete']);
  });

  it('round-trips every object grant and preserves untouched grants', () => {
    const grants = [
      'app.sellium:hidden',
      'chat:send',
      'customers.name:edit',
      'customers.name:read',
      'customers:create',
      'customers:modify_all',
      'customers:view_all',
      'orders:edit',
      'orders:read',
      'setup:manage',
      'tab.sellium.customers:available',
      'tool.assistant:execute',
    ];
    const rows = grantsToMatrix(grants, FALLBACK_OBJECT_CATALOG);
    expect(matrixToGrants(rows, grants, FALLBACK_OBJECT_CATALOG)).toEqual(grants);
  });

  it('replaces a legacy :write with create + edit on save', () => {
    const grants = ['customers:read', 'customers:write'];
    const rows = grantsToMatrix(grants, FALLBACK_OBJECT_CATALOG);
    expect(matrixToGrants(rows, grants, FALLBACK_OBJECT_CATALOG)).toEqual([
      'customers:create',
      'customers:edit',
      'customers:read',
    ]);
  });

  it('preserves field grants when rewriting the object matrix', () => {
    const rows = emptyMatrix().map((row) =>
      row.resource === 'products' ? { ...row, canRead: true } : row,
    );
    expect(
      matrixToGrants(rows, ['chat:send', 'customers.name:read', 'customers:edit']),
    ).toEqual(['chat:send', 'customers.name:read', 'products:read']);
  });

  it('maps field read/edit grants', () => {
    const rows = grantsToFieldMatrix(
      ['customers.name:read', 'customers.name:edit', 'products.sku:read'],
      FALLBACK_FIELDS,
    );
    const name = rows.find(
      (r) => r.resource === 'customers' && r.fieldApiName === 'name',
    );
    const sku = rows.find(
      (r) => r.resource === 'products' && r.fieldApiName === 'sku',
    );
    expect(name).toMatchObject({ canRead: true, canEdit: true });
    expect(sku).toMatchObject({ canRead: true, canEdit: false });
  });

  it('combines object and field matrices without dropping unrelated grants', () => {
    const objects = emptyMatrix().map((row) =>
      row.resource === 'customers'
        ? { ...row, canRead: true, canCreate: false, canEdit: false, canDelete: false }
        : row,
    );
    const fields = emptyFieldMatrix(FALLBACK_FIELDS).map((row) =>
      row.resource === 'customers' && row.fieldApiName === 'email'
        ? { ...row, canRead: true, canEdit: true }
        : row,
    );
    expect(
      combineMatrices(objects, fields, ['chat:send', 'app.sellium:hidden']),
    ).toEqual([
      'app.sellium:hidden',
      'chat:send',
      'customers.email:edit',
      'customers.email:read',
      'customers:read',
    ]);
  });

  it('detects when a set is fully applied on a role', () => {
    const role = new Set(['customers:read', 'customers:write', 'orders:read']);
    expect(isSetFullyApplied(role, ['customers:read', 'customers:write'])).toBe(
      true,
    );
    expect(isSetFullyApplied(role, ['customers:read', 'products:read'])).toBe(
      false,
    );
    expect(isSetFullyApplied(role, [])).toBe(false);
  });

  it('fieldMatrixToGrants preserves object-level grants', () => {
    const fields = emptyFieldMatrix(FALLBACK_FIELDS).map((row) =>
      row.resource === 'orders' && row.fieldApiName === 'status'
        ? { ...row, canRead: true, canEdit: false }
        : row,
    );
    expect(fieldMatrixToGrants(fields, ['orders:read', 'orders:edit'])).toEqual([
      'orders.status:read',
      'orders:edit',
      'orders:read',
    ]);
  });

  it('seeds all field FLS when object write turns on', () => {
    const empty = emptyFieldMatrix(FALLBACK_FIELDS);
    const seeded = seedFieldMatrixFromObjectChange(
      empty,
      'customers',
      { canRead: false, canCreate: false, canEdit: false },
      { canRead: true, canCreate: true, canEdit: true },
    );
    expect(
      seeded.filter((r) => r.resource === 'customers'),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fieldApiName: 'name', canRead: true, canEdit: true }),
        expect.objectContaining({ fieldApiName: 'email', canRead: true, canEdit: true }),
      ]),
    );
    expect(seeded.find((r) => r.resource === 'products')).toMatchObject({
      canRead: false,
      canEdit: false,
    });
  });

  it('clears field edit when object write turns off, keeps read', () => {
    const open = emptyFieldMatrix(FALLBACK_FIELDS).map((row) =>
      row.resource === 'customers'
        ? { ...row, canRead: true, canEdit: true }
        : row,
    );
    const next = seedFieldMatrixFromObjectChange(
      open,
      'customers',
      { canRead: true, canCreate: true, canEdit: true },
      { canRead: true, canCreate: false, canEdit: false },
    );
    expect(next.find((r) => r.fieldApiName === 'name' && r.resource === 'customers')).toMatchObject({
      canRead: true,
      canEdit: false,
    });
  });

  it('seeds unchecked FLS on save when object CRUD is on', () => {
    const objects = emptyMatrix().map((row) =>
      row.resource === 'customers'
        ? { ...row, canRead: true, canCreate: true, canEdit: true, canDelete: false }
        : row,
    );
    const fields = emptyFieldMatrix(FALLBACK_FIELDS);
    const seeded = seedUncheckedFieldsFromObject(fields, objects);
    expect(
      seeded.filter((r) => r.resource === 'customers').every((r) => r.canRead && r.canEdit),
    ).toBe(true);
    expect(seeded.find((r) => r.resource === 'products')).toMatchObject({
      canRead: false,
      canEdit: false,
    });
  });

  it('does not overwrite explicit FLS on save seed', () => {
    const objects = emptyMatrix().map((row) =>
      row.resource === 'customers'
        ? { ...row, canRead: true, canCreate: true, canEdit: true, canDelete: false }
        : row,
    );
    const fields = emptyFieldMatrix(FALLBACK_FIELDS).map((row) =>
      row.resource === 'customers' && row.fieldApiName === 'name'
        ? { ...row, canRead: true, canEdit: false }
        : row.resource === 'customers' && row.fieldApiName === 'email'
          ? { ...row, canRead: true, canEdit: true }
          : row,
    );
    const seeded = seedUncheckedFieldsFromObject(fields, objects);
    expect(seeded.find((r) => r.fieldApiName === 'name')).toMatchObject({
      canRead: true,
      canEdit: false,
    });
  });

  it('includes custom objects from a dynamic catalog', () => {
    const catalog = [
      ...FALLBACK_OBJECT_CATALOG,
      {
        resource: 'project',
        label: 'Project',
        apiName: 'Project__c',
        isSystem: false,
      },
    ];
    const rows = grantsToMatrix(['project:read', 'project:create'], catalog);
    expect(rows.find((r) => r.resource === 'project')).toMatchObject({
      label: 'Project',
      canRead: true,
      canCreate: true,
      canEdit: false,
    });
  });
});
