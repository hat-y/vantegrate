// «Ver todos» only leads to a list that exists.
import { describe, expect, it, vi } from 'vitest';
import { loadRelatedListsForRecord } from '../loadRelatedLists';

const apps = vi.fn();
const lookup = { id: 'f', apiName: 'customerId', label: 'Cliente', kind: 'lookup', isActive: true, config: { objectApiName: 'Customer' } };
vi.mock('@/core/lib/backServerFetch', () => ({
  backServerFetch: async (path: string) =>
    path.startsWith('/objects?')
      ? { items: [{ apiName: 'Visit__c', label: 'Visita', pluralLabel: 'Visitas' }, { apiName: 'Category', label: 'Categoría' }] }
      : { fields: { items: path.includes('Visit__c') ? [lookup] : [] } },
}));
vi.mock('@/core/navigation/serverNavigation', () => ({ resolveCustomNavigation: () => apps() }));
vi.mock('../relatedPage', () => ({
  isDenied: () => false,
  readRelatedPage: async () => ({ items: [], total: 0, nextCursor: null }),
  relatedLookupOptions: async () => ({}),
}));

const hrefOf = async () => (await loadRelatedListsForRecord('Customer', 'c1'))[0]?.listHref;

describe('the list behind a related list of a custom object', () => {
  it('is the tab of the person that shows the object', async () => {
    apps.mockResolvedValue([{ NAME: 'campo', tabs: [{ ID: 'tab-dynamic-Visit__c', SLUG: 'visitas', OBJECT_API_NAME: 'Visit__c' }] }]);
    expect(await hrefOf()).toBe('/campo/visitas');
  });

  it('is none without such a tab, or when the navigation cannot be read', async () => {
    apps.mockResolvedValue([{ NAME: 'sellium', tabs: [] }]);
    expect(await hrefOf()).toBeNull();
    apps.mockRejectedValue(new Error('down'));
    expect(await hrefOf()).toBeNull();
  });
});
