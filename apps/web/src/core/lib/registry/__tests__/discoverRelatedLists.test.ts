import { describe, expect, it } from 'vitest';
import type { FieldDefinition } from '@/custom/types/customObjects';
import {
  discoverRelatedLists,
  normalizeObjectApiName,
} from '../discoverRelatedLists';
import { promoteLookupLikeFields, resolveLookupTarget } from '../lookupTarget';
import { pickRelatedListColumns } from '../loadRelatedLists';

function field(
  overrides: Partial<FieldDefinition> & Pick<FieldDefinition, 'apiName' | 'kind'>,
): FieldDefinition {
  return {
    id: overrides.id ?? `id-${overrides.apiName}`,
    objectId: 'obj-1',
    label: overrides.label ?? overrides.apiName,
    required: false,
    isUnique: false,
    defaultValue: null,
    config: overrides.config ?? null,
    isIndexed: false,
    isActive: overrides.isActive ?? true,
    displayOrder: overrides.displayOrder ?? 0,
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('normalizeObjectApiName', () => {
  it('strips __c and lowercases', () => {
    expect(normalizeObjectApiName('Customer__c')).toBe('customer');
    expect(normalizeObjectApiName('Customer')).toBe('customer');
  });
});

describe('resolveEntitySlug', () => {
  it('maps built-in objects to English plural Sellium route slugs', async () => {
    const { resolveEntitySlug } = await import('../discoverRelatedLists');
    expect(resolveEntitySlug({ apiName: 'Category' })).toBe('categories');
    expect(resolveEntitySlug({ apiName: 'Customer' })).toBe('customers');
    expect(resolveEntitySlug({ apiName: 'Product' })).toBe('products');
    expect(resolveEntitySlug({ apiName: 'Order' })).toBe('orders');
  });
});

describe('resolveLookupTarget', () => {
  it('prefers targetObjectKey over objectApiName', () => {
    expect(
      resolveLookupTarget(
        field({
          apiName: 'customerId',
          kind: 'lookup',
          config: { targetObjectKey: 'Customer', objectApiName: 'Other' },
        }),
      ),
    ).toBe('Customer');
  });

  it('honours backend objectApiName when targetObjectKey is absent', () => {
    expect(
      resolveLookupTarget(
        field({
          apiName: 'accountId',
          kind: 'lookup',
          config: { objectApiName: 'Account' },
        }),
      ),
    ).toBe('Account');
  });

  it('maps familyId to Category instead of inventing Family', () => {
    expect(
      resolveLookupTarget(
        field({ apiName: 'familyId', kind: 'lookup', config: null }),
      ),
    ).toBe('Category');
  });

  it('PascalCases the Id-suffix heuristic (productId → Product)', () => {
    expect(
      resolveLookupTarget(
        field({
          apiName: 'productId',
          kind: 'lookup',
          config: null,
        }),
      ),
    ).toBe('Product');
  });
});

describe('discoverRelatedLists', () => {
  it('returns child objects whose lookup points at the parent', () => {
    const objects = [
      { apiName: 'Customer', label: 'Cliente', pluralLabel: 'Clientes' },
      { apiName: 'Order', label: 'Pedido', pluralLabel: 'Pedidos' },
      { apiName: 'Product', label: 'Producto', pluralLabel: 'Productos' },
    ];
    const fieldsByObject = new Map<string, FieldDefinition[]>([
      [
        'Order',
        [
          field({
            apiName: 'customerId',
            kind: 'lookup',
            label: 'Cliente',
            config: { objectApiName: 'Customer' },
            displayOrder: 1,
          }),
          field({ apiName: 'Name', kind: 'text', displayOrder: 0 }),
        ],
      ],
      [
        'Product',
        [field({ apiName: 'Name', kind: 'text', displayOrder: 0 })],
      ],
    ]);

    const related = discoverRelatedLists('Customer', objects, fieldsByObject);
    expect(related).toHaveLength(1);
    expect(related[0]).toMatchObject({
      childObjectApiName: 'Order',
      foreignKeyFieldApiName: 'customerId',
      label: 'Pedidos',
      singularLabel: 'Pedido',
      slug: 'orders',
    });
  });

  it('discovers Category → Product via familyId', () => {
    const objects = [
      { apiName: 'Category', label: 'Categoría', pluralLabel: 'Categorías' },
      { apiName: 'Product', label: 'Producto', pluralLabel: 'Productos' },
    ];
    const fieldsByObject = new Map<string, FieldDefinition[]>([
      [
        'Product',
        [
          field({
            apiName: 'familyId',
            kind: 'lookup',
            label: 'Categoría',
            config: { objectApiName: 'Category' },
            displayOrder: 1,
          }),
          field({ apiName: 'Name', kind: 'text', displayOrder: 0 }),
        ],
      ],
    ]);

    const related = discoverRelatedLists('Category', objects, fieldsByObject);
    expect(related).toHaveLength(1);
    expect(related[0]).toMatchObject({
      childObjectApiName: 'Product',
      foreignKeyFieldApiName: 'familyId',
      label: 'Productos',
      slug: 'products',
    });
  });

  it('discovers reverse lists from stale text *Id fields, not only kind=lookup', () => {
    const objects = [
      { apiName: 'Customer', label: 'Cliente', pluralLabel: 'Clientes' },
      { apiName: 'Order', label: 'Pedido', pluralLabel: 'Pedidos' },
    ];
    const fieldsByObject = new Map<string, FieldDefinition[]>([
      [
        'Order',
        [field({ apiName: 'customerId', kind: 'text', label: 'Cliente' })],
      ],
    ]);
    const related = discoverRelatedLists('Customer', objects, fieldsByObject);
    expect(related).toHaveLength(1);
    expect(related[0]?.foreignKeyFieldApiName).toBe('customerId');
  });

  it('discovers Category → Productos after promoting stale familyId text', () => {
    const objects = [
      { apiName: 'Category', label: 'Categoría', pluralLabel: 'Categorías' },
      { apiName: 'Product', label: 'Producto', pluralLabel: 'Productos' },
    ];
    const fieldsByObject = new Map<string, FieldDefinition[]>([
      [
        'Product',
        promoteLookupLikeFields(
          [field({ apiName: 'familyId', kind: 'text', label: 'Familia' })],
          objects,
        ),
      ],
    ]);
    const related = discoverRelatedLists('Category', objects, fieldsByObject);
    expect(related).toHaveLength(1);
    expect(related[0]?.foreignKeyFieldApiName).toBe('familyId');
  });

  it('matches parent apiName with __c suffix differences', () => {
    const objects = [
      { apiName: 'Account__c', pluralLabel: 'Cuentas' },
      { apiName: 'Pedido_Morala__c', pluralLabel: 'Pedidos' },
    ];
    const fieldsByObject = new Map<string, FieldDefinition[]>([
      [
        'Pedido_Morala__c',
        [
          field({
            apiName: 'Cliente__c',
            kind: 'lookup',
            config: { objectApiName: 'Account' },
          }),
        ],
      ],
    ]);

    const related = discoverRelatedLists('Account__c', objects, fieldsByObject);
    expect(related).toHaveLength(1);
    expect(related[0].childObjectApiName).toBe('Pedido_Morala__c');
  });

  it('skips inactive objects and inactive lookup fields', () => {
    const objects = [
      { apiName: 'Customer', pluralLabel: 'Clientes' },
      { apiName: 'Order', pluralLabel: 'Pedidos', isActive: false },
      { apiName: 'Invoice', pluralLabel: 'Facturas' },
    ];
    const fieldsByObject = new Map<string, FieldDefinition[]>([
      [
        'Order',
        [
          field({
            apiName: 'customerId',
            kind: 'lookup',
            config: { objectApiName: 'Customer' },
          }),
        ],
      ],
      [
        'Invoice',
        [
          field({
            apiName: 'customerId',
            kind: 'lookup',
            config: { objectApiName: 'Customer' },
            isActive: false,
          }),
        ],
      ],
    ]);

    expect(discoverRelatedLists('Customer', objects, fieldsByObject)).toEqual([]);
  });

  it('emits one related list per lookup field when a child has many', () => {
    const objects = [
      { apiName: 'Account', pluralLabel: 'Cuentas' },
      { apiName: 'Order', pluralLabel: 'Pedidos' },
    ];
    const fieldsByObject = new Map<string, FieldDefinition[]>([
      [
        'Order',
        [
          field({
            apiName: 'billToId',
            kind: 'lookup',
            config: { objectApiName: 'Account' },
          }),
          field({
            apiName: 'shipToId',
            kind: 'lookup',
            config: { objectApiName: 'Account' },
          }),
        ],
      ],
    ]);

    const related = discoverRelatedLists('Account', objects, fieldsByObject);
    expect(related.map((r) => r.foreignKeyFieldApiName).sort()).toEqual([
      'billToId',
      'shipToId',
    ]);
  });
});

describe('promoteLookupLikeFields', () => {
  it('promotes stale Order text FKs when Customer/Product exist', () => {
    const promoted = promoteLookupLikeFields(
      [
        field({ apiName: 'Name', kind: 'text' }),
        field({ apiName: 'customerId', kind: 'text', label: 'Cliente' }),
        field({ apiName: 'productId', kind: 'text', label: 'Producto' }),
      ],
      [
        { apiName: 'Customer' },
        { apiName: 'Product' },
        { apiName: 'Order' },
      ],
    );

    expect(promoted.find((f) => f.apiName === 'customerId')).toMatchObject({
      kind: 'lookup',
      config: { objectApiName: 'Customer' },
    });
    expect(promoted.find((f) => f.apiName === 'productId')).toMatchObject({
      kind: 'lookup',
      config: { objectApiName: 'Product' },
    });
    expect(promoted.find((f) => f.apiName === 'Name')?.kind).toBe('text');
  });

  it('promotes familyId to a Category lookup when Category exists', () => {
    const promoted = promoteLookupLikeFields(
      [field({ apiName: 'familyId', kind: 'text', label: 'Familia' })],
      [{ apiName: 'Product' }, { apiName: 'Category' }],
    );
    expect(promoted[0]).toMatchObject({
      kind: 'lookup',
      config: { objectApiName: 'Category' },
    });
  });

  it('does not invent a Family lookup when Category is absent', () => {
    const promoted = promoteLookupLikeFields(
      [field({ apiName: 'familyId', kind: 'text', label: 'Familia' })],
      [{ apiName: 'Product' }],
    );
    expect(promoted[0]?.kind).toBe('text');
  });

  it('lets discoverRelatedLists see Customer → Pedidos after promotion', () => {
    const objects = [
      { apiName: 'Customer', label: 'Cliente', pluralLabel: 'Clientes' },
      { apiName: 'Order', label: 'Pedido', pluralLabel: 'Pedidos' },
    ];
    const fieldsByObject = new Map<string, FieldDefinition[]>([
      [
        'Order',
        promoteLookupLikeFields(
          [field({ apiName: 'customerId', kind: 'text', label: 'Cliente' })],
          objects,
        ),
      ],
    ]);

    const related = discoverRelatedLists('Customer', objects, fieldsByObject);
    expect(related).toHaveLength(1);
    expect(related[0]).toMatchObject({
      childObjectApiName: 'Order',
      foreignKeyFieldApiName: 'customerId',
      slug: 'orders',
    });
  });
});

describe('pickRelatedListColumns', () => {
  it('prefers Name and status and caps columns', () => {
    const columns = pickRelatedListColumns([
      field({ apiName: 'qty', kind: 'number', label: 'Cantidad', displayOrder: 3 }),
      field({ apiName: 'Name', kind: 'text', label: 'Nombre', displayOrder: 0 }),
      field({ apiName: 'status', kind: 'picklist', label: 'Estado', displayOrder: 1 }),
      field({ apiName: 'notes', kind: 'text', label: 'Notas', displayOrder: 2 }),
      field({
        apiName: 'customerId',
        kind: 'lookup',
        label: 'Cliente',
        displayOrder: 4,
        config: { objectApiName: 'Customer' },
      }),
    ]);

    expect(columns.map((c) => c.apiName)).toEqual([
      'Name',
      'status',
      'notes',
      'qty',
      'customerId',
    ]);
  });

  it('puts scalar columns before leftover lookups so empty FKs do not crowd the grid', () => {
    const columns = pickRelatedListColumns([
      field({
        apiName: 'productId',
        kind: 'lookup',
        label: 'Producto',
        displayOrder: 1,
        config: { objectApiName: 'Product' },
      }),
      field({ apiName: 'Name', kind: 'text', label: 'Nombre', displayOrder: 0 }),
      field({ apiName: 'status', kind: 'picklist', label: 'Estado', displayOrder: 2 }),
      field({ apiName: 'notes', kind: 'text', label: 'Notas', displayOrder: 3 }),
    ]);
    expect(columns.map((c) => c.apiName)).toEqual([
      'Name',
      'status',
      'notes',
      'productId',
    ]);
  });

  it('skips array fields so items[] does not occupy a compact grid column', () => {
    const columns = pickRelatedListColumns([
      field({ apiName: 'Name', kind: 'text', label: 'Nombre', displayOrder: 0 }),
      field({ apiName: 'status', kind: 'picklist', label: 'Estado', displayOrder: 1 }),
      field({ apiName: 'items', kind: 'array', label: 'Ítems', displayOrder: 2 }),
      field({ apiName: 'notes', kind: 'text', label: 'Notas', displayOrder: 3 }),
    ]);
    expect(columns.map((c) => c.apiName)).toEqual(['Name', 'status', 'notes']);
  });
});
