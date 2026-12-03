import { describe, expect, it } from 'vitest';
import { buildSetupObjectCatalog } from '../buildCatalog';
import { permissionResourceFromApiName } from '../resourceKey';

describe('permissionResourceFromApiName', () => {
  it('maps built-in apiNames to plural RBAC keys', () => {
    expect(permissionResourceFromApiName('Category', true)).toBe('categories');
    expect(permissionResourceFromApiName('Customer', true)).toBe('customers');
    expect(permissionResourceFromApiName('Product', true)).toBe('products');
    expect(permissionResourceFromApiName('Order', true)).toBe('orders');
  });

  it('strips __c for custom types', () => {
    expect(permissionResourceFromApiName('Project__c', false)).toBe('project');
    expect(permissionResourceFromApiName('Ticket', false)).toBe('ticket');
  });

  it('infers system vs custom when isSystem is omitted', () => {
    expect(permissionResourceFromApiName('Customer')).toBe('customers');
    expect(permissionResourceFromApiName('Project__c')).toBe('project');
  });
});

describe('buildSetupObjectCatalog', () => {
  it('includes active objects/fields without legacy Category when absent', () => {
    const catalog = buildSetupObjectCatalog(
      [
        {
          apiName: 'Customer',
          label: 'Customer',
          isSystem: true,
          isActive: true,
        },
        {
          apiName: 'Ghost__c',
          label: 'Ghost',
          isSystem: false,
          isActive: false,
        },
        {
          apiName: 'Project__c',
          label: 'Project',
          isSystem: false,
          isActive: true,
        },
      ],
      new Map([
        [
          'Customer',
          [
            { apiName: 'email', label: 'Email', isActive: true, displayOrder: 2 },
            { apiName: 'name', label: 'Name', isActive: true, displayOrder: 1 },
            { apiName: 'secret', label: 'Secret', isActive: false },
          ],
        ],
        [
          'Project__c',
          [{ apiName: 'title__c', label: 'Title', isActive: true }],
        ],
      ]),
    );

    expect(catalog.objects.map((o) => o.resource)).toEqual([
      'customers',
      'project',
    ]);
    expect(catalog.fields.filter((f) => f.resource === 'customers')).toEqual([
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
    ]);
    expect(catalog.fields.some((f) => f.resource === 'project')).toBe(true);
    expect(catalog.fields.some((f) => f.resource === 'categories')).toBe(false);
  });

  it('does not duplicate categories when Category object owns the resource', () => {
    const catalog = buildSetupObjectCatalog(
      [
        {
          apiName: 'Category',
          label: 'Categoría',
          isSystem: true,
          isActive: true,
        },
      ],
      new Map([
        [
          'Category',
          [{ apiName: 'slug', label: 'Slug', isActive: true, displayOrder: 1 }],
        ],
      ]),
    );
    expect(catalog.objects.filter((o) => o.resource === 'categories')).toHaveLength(
      1,
    );
    expect(catalog.objects[0]?.apiName).toBe('Category');
  });
});
