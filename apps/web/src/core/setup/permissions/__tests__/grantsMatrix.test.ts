import { describe, expect, it } from 'vitest';
import {
  combineMatrices,
  diffRoleGrants,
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
  it('maps read/write/delete grants into a CRUD-shaped matrix', () => {
    const rows = grantsToMatrix(
      ['customers:read', 'customers:write', 'customers:delete', 'orders:read'],
      FALLBACK_OBJECT_CATALOG,
    );
    const customers = rows.find((r) => r.resource === 'customers');
    const orders = rows.find((r) => r.resource === 'orders');
    const products = rows.find((r) => r.resource === 'products');

    expect(customers).toMatchObject({
      canRead: true,
      canCreate: true,
      canEdit: true,
      canDelete: true,
    });
    expect(orders).toMatchObject({
      canRead: true,
      canCreate: false,
      canEdit: false,
      canDelete: false,
    });
    expect(products).toMatchObject({
      canRead: false,
      canCreate: false,
      canEdit: false,
      canDelete: false,
    });
  });

  it('maps write without delete independently', () => {
    const rows = grantsToMatrix(
      ['customers:read', 'customers:write'],
      FALLBACK_OBJECT_CATALOG,
    );
    expect(rows.find((r) => r.resource === 'customers')).toMatchObject({
      canCreate: true,
      canEdit: true,
      canDelete: false,
    });
  });

  it('emits :read, :write, and :delete keys from matrix checkboxes', () => {
    const rows = emptyMatrix().map((row) =>
      row.resource === 'customers'
        ? {
            ...row,
            canRead: true,
            canCreate: true,
            canEdit: true,
            canDelete: true,
          }
        : row,
    );
    expect(matrixToGrants(rows)).toEqual([
      'customers:delete',
      'customers:read',
      'customers:write',
    ]);
  });

  it('does not emit :write when only Eliminar is checked', () => {
    const rows = emptyMatrix().map((row) =>
      row.resource === 'customers'
        ? {
            ...row,
            canRead: false,
            canCreate: false,
            canEdit: false,
            canDelete: true,
          }
        : row,
    );
    expect(matrixToGrants(rows)).toEqual(['customers:delete']);
  });

  it('preserves field grants when rewriting the object matrix', () => {
    const rows = emptyMatrix().map((row) =>
      row.resource === 'products'
        ? { ...row, canRead: true, canCreate: false, canEdit: false, canDelete: false }
        : row,
    );
    expect(
      matrixToGrants(rows, ['chat:send', 'customers.name:read', 'customers:write']),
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

  it('diffs role grants only within the owned key universe', () => {
    const current = new Set([
      'customers:read',
      'customers:write',
      'users:read',
      'chat:send',
    ]);
    const owned = new Set([
      'customers:read',
      'customers:write',
      'customers:delete',
      'chat:send',
      'chat:read',
    ]);
    const patch = diffRoleGrants(
      ['customers:read', 'customers:delete', 'chat:read'],
      current,
      owned,
    );
    expect(patch).toEqual(
      expect.arrayContaining([
        { permissionKey: 'customers:write', effect: 'deny' },
        { permissionKey: 'customers:delete', effect: 'allow' },
        { permissionKey: 'chat:send', effect: 'deny' },
        { permissionKey: 'chat:read', effect: 'allow' },
      ]),
    );
    expect(patch).toHaveLength(4);
    expect(patch.find((p) => p.permissionKey === 'users:read')).toBeUndefined();
  });

  it('fieldMatrixToGrants preserves object-level grants', () => {
    const fields = emptyFieldMatrix(FALLBACK_FIELDS).map((row) =>
      row.resource === 'orders' && row.fieldApiName === 'status'
        ? { ...row, canRead: true, canEdit: false }
        : row,
    );
    expect(fieldMatrixToGrants(fields, ['orders:read', 'orders:write'])).toEqual([
      'orders.status:read',
      'orders:read',
      'orders:write',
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
    const rows = grantsToMatrix(['project:read', 'project:write'], catalog);
    expect(rows.find((r) => r.resource === 'project')).toMatchObject({
      label: 'Project',
      canRead: true,
      canCreate: true,
    });
  });
});
