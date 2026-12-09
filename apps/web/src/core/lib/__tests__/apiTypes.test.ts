import { describe, expect, it } from 'vitest';
import type { NavigationDto, Problem } from '@vantegrate/api-types';

describe('@vantegrate/api-types', () => {
  it('resolves the generated contract types (type-checked by tsc)', () => {
    const nav: NavigationDto = {
      apps: [
        {
          slug: 'sellium',
          label: 'Sellium',
          sortOrder: 1,
          tabs: [
            { slug: 'products', label: 'Products', objectApiName: 'product', config: {}, sortOrder: 1, defaultOn: true },
          ],
        },
      ],
    };
    const problem: Problem = {
      type: 'urn:vantegrate:problem:not-found',
      title: 'Not Found',
      status: 404,
      detail: 'x',
      instance: '/api/v1/x',
      traceId: 't',
      errors: [],
      code: 'NOT_FOUND',
    };
    expect(nav.apps[0].tabs[0].slug).toBe('products');
    expect(problem.status).toBe(404);
  });
});
