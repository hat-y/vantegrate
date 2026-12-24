// What a related list is told when its page cannot be read.
import { describe, expect, it, vi } from 'vitest';
import { CustomObjectError } from '@/core/types/customObjects';
import { relatedPageAction } from '../RelatedList.actions';

const read = vi.fn();
vi.mock('@/core/lib/registry/relatedPage', () => ({
  readRelatedPage: (...args: unknown[]) => read(...args),
  relatedLookupOptions: async () => ({}),
}));
vi.mock('@/core/lib/customObjectsClient', () => ({ listFields: async () => [] }));

const ask = async (status: number, code: string) => {
  read.mockRejectedValue(new CustomObjectError(status, code, 'Unknown filter key: x'));
  return relatedPageAction({ childApiName: 'Product', foreignKey: 'categoryId', parentId: 'c1', query: { page: 1 } });
};

describe('relatedPageAction', () => {
  it('tells apart what retrying cannot fix', async () => {
    expect(await ask(422, 'INVALID_FILTER_VALUE')).toEqual({ kind: 'error', error: 'No se pudo aplicar el filtro.', refused: 'filter' });
    expect(await ask(400, 'INVALID_SORT_KEY')).toEqual({ kind: 'error', error: 'No se pudo ordenar por esa columna.', refused: 'sort' });
    expect(await ask(403, 'FORBIDDEN')).toMatchObject({ refused: 'access' });
    const passing = await ask(503, 'NOT_READY');
    expect(passing).not.toHaveProperty('refused');
    expect(JSON.stringify(passing)).not.toContain('Unknown filter key');
  });
});
