import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { objectHasRecordPage } from '@/core/lib/registry/recordPages';
import { resolveEntitySlug } from '@/core/lib/registry/discoverRelatedLists';

describe('objectHasRecordPage', () => {
  it.each(['Customer', 'Order', 'Product', 'Category'])('%s tiene ficha y la ruta existe', (apiName) => {
    expect(objectHasRecordPage(apiName)).toBe(true);
    const slug = resolveEntitySlug({ apiName });
    const page = new URL(`../../../../app/(app)/sellium/${slug}/[id]/page.tsx`, import.meta.url);
    expect(existsSync(fileURLToPath(page))).toBe(true);
  });

  it.each(['Ticket__c', 'Customer__c', 'Ticket'])('%s no tiene ficha', (apiName) => {
    expect(objectHasRecordPage(apiName)).toBe(false);
  });
});
