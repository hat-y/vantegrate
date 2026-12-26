// @vitest-environment node
/** How many records a question holds, counted by the server (sellium-excel S8). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/core/lib/backServerFetch', () => ({ backServerFetch: vi.fn() }));

import { backServerFetch } from '@/core/lib/backServerFetch';
import { countRecords } from '@/core/lib/customObjectsClient';

const asked = () => {
  const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
  const url = new URL(path as string, 'http://x');
  return [url.pathname, Object.fromEntries(url.searchParams)];
};

beforeEach(() => vi.mocked(backServerFetch).mockReset().mockResolvedValue({ items: [], total: 41 }));

describe('countRecords', () => {
  it('without a search asks the offset page for one row', async () => {
    await expect(countRecords({ apiName: 'Product', filter: { status: 'activo' }, lowStock: true })).resolves.toBe(41);
    expect(asked()).toEqual([
      '/objects/Product/records',
      { page: '1', pageSize: '1', legacy: 'offset', 'filter[status]': 'activo', lowStock: 'true' },
    ]);
  });

  it('with a search asks the cursor page, which applies it and counts when asked', async () => {
    await expect(countRecords({ apiName: 'Product', q: 'taladro' })).resolves.toBe(41);
    expect(asked()).toEqual(['/objects/Product/records', { limit: '1', total: 'true', q: 'taladro' }]);
  });

  it.each([undefined, null, '41'])('is unknown when the total is %o', async (total) => {
    vi.mocked(backServerFetch).mockResolvedValue({ items: [], total });
    await expect(countRecords({ apiName: 'Product' })).resolves.toBeNull();
  });
});
