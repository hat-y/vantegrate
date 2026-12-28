/** The list of categories offers to bring them from a file and is otherwise as any other list. */
import { describe, expect, it } from 'vitest';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import { cardSummary } from '../listCard';
import { listProfile } from '../listProfiles';
import { listStates } from '../listStates';

const field = (apiName: string, kind = 'text') =>
  ({ id: apiName, apiName, label: apiName, kind, config: {}, isActive: true, displayOrder: 0, required: false }) as unknown as FieldDefinition;
const record = (data: Record<string, unknown>) => ({ id: 'r1', data }) as unknown as RecordEnvelope;

describe('categories', () => {
  const fields = [field('Name'), field('slug'), field('description'), field('status', 'picklist')];

  it('only turn on the import', () => {
    expect(listProfile('Category')).toMatchObject({ one: 'categoría', many: 'categorías', imports: true, exports: false });
  });

  it('keep the generic card on a phone and no states', () => {
    expect(cardSummary('Category', record({ Name: 'Rubro', status: 'inactivo' }), fields, undefined)).toBeNull();
    expect(listStates('Category', fields)).toEqual([]);
  });

  it('leave the cards of products and customers as they were', () => {
    const product = cardSummary('Product', record({ Name: 'Taladro', sku: 'T-1' }), [field('Name'), field('sku')], undefined);
    expect(product).toMatchObject({ meta: ['T-1'], figure: null, notes: [] });
    const customer = cardSummary('Customer', record({ Name: 'Ana', phone: '11' }), [field('Name'), field('phone')], undefined);
    expect(customer).toMatchObject({ meta: ['11'], figure: null, notes: [] });
  });
});
