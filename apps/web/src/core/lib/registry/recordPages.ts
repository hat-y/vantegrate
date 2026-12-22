/**
 * The one list of objects that have a record page (`/sellium/<slug>/<id>`): the built-ins, with
 * their route slug. Custom objects (`__c`) only have a list, so a reference to one is never a link.
 */
export const RECORD_PAGE_SLUGS: Readonly<Record<string, string>> = {
  category: 'categories',
  customer: 'customers',
  order: 'orders',
  product: 'products',
};

export function objectHasRecordPage(apiName: string): boolean {
  return Object.hasOwn(RECORD_PAGE_SLUGS, apiName.trim().toLowerCase());
}
