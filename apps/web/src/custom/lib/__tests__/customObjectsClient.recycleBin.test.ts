// @vitest-environment node
// listRecords({ deleted: true }) is the Recycle Bin request (D66): `deleted=true`, always the
// offset envelope (a cursor or a bare `q` must not switch it to the cursor page), and a normal
// list never carries the parameter.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/core/lib/backServerFetch', () => ({
  backServerFetch: vi.fn(),
}));

import { backServerFetch } from '@/core/lib/backServerFetch';
import { listRecords } from '@/custom/lib/customObjectsClient';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(backServerFetch).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
});

async function requested(input: Parameters<typeof listRecords>[0]): Promise<URLSearchParams> {
  await listRecords(input);
  const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
  expect(String(path).startsWith('/objects/Customer/records?')).toBe(true);
  return new URLSearchParams(String(path).split('?')[1]);
}

describe('listRecords deleted (Recycle Bin)', () => {
  it('asks for the deleted rows with offset paging', async () => {
    const qs = await requested({ apiName: 'Customer', deleted: true, page: 2, pageSize: 10 });
    expect(qs.get('deleted')).toBe('true');
    expect(qs.get('legacy')).toBe('offset');
    expect(qs.get('page')).toBe('2');
    expect(qs.get('pageSize')).toBe('10');
  });

  it('stays on offset paging even with a search text, and never sends a cursor mode', async () => {
    const qs = await requested({ apiName: 'Customer', deleted: true, q: 'ana' });
    expect(qs.get('legacy')).toBe('offset');
    expect(qs.get('q')).toBe('ana');
    expect(qs.has('cursor')).toBe(false);
  });

  it('a normal list does not carry the parameter', async () => {
    const qs = await requested({ apiName: 'Customer', page: 1, pageSize: 20 });
    expect(qs.has('deleted')).toBe(false);
  });
});
