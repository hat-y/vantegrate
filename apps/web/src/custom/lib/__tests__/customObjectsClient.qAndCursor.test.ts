// @vitest-environment node
// ---------------------------------------------------------------------------
// customObjectsClient.qAndCursor.test.ts — exercises buildListQuery's
// cursor / limit / legacy / q handling (PR3a) and confirms listRecords
// threads the new params through the URL.
//
// REQ-FE-URL-001 / REQ-FE-PAGE-* (URL round-tripping for the new query params).
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/core/lib/backServerFetch', () => ({
  backServerFetch: vi.fn(),
}));

import { backServerFetch } from '@/core/lib/backServerFetch';
import { listRecords } from '@/custom/lib/customObjectsClient';

beforeEach(() => {
  vi.clearAllMocks();
});

function makeCursorEnvelope() {
  return {
    items: [],
    nextCursor: 'eyJ2IjoxLCJrIjoiY3Vyc29yIn0',
    pageSize: 20,
  };
}

function makeOffsetEnvelope() {
  return {
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
  };
}

describe('listRecords URL round-tripping (PR3a)', () => {
  it('cursor mode (default): emits ?limit + ?cursor, never ?page or ?pageSize', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({
      apiName: 'Invoice',
      limit: 20,
      cursor: 'eyJ2Ijox',
    });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(path).toContain('limit=20');
    expect(path).toContain('cursor=eyJ2Ijox');
    expect(path).not.toContain('page=');
    expect(path).not.toContain('pageSize=');
  });

  it('legacy mode (?legacy=offset): emits ?page + ?pageSize + ?legacy=offset', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeOffsetEnvelope());
    await listRecords({
      apiName: 'Invoice',
      page: 2,
      pageSize: 50,
      legacy: 'offset',
    });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(path).toContain('page=2');
    expect(path).toContain('pageSize=50');
    expect(path).toContain('legacy=offset');
    expect(path).not.toContain('limit=');
    expect(path).not.toContain('cursor=');
  });

  it('?q=acme emits the q param verbatim in the URL', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({ apiName: 'Invoice', q: 'acme' });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(path).toContain('q=acme');
  });

  it('?q= with whitespace-only is omitted from the URL', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({ apiName: 'Invoice', q: '   ' });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(path).not.toContain('q=');
  });

  it('?q= trims surrounding whitespace before encoding', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({ apiName: 'Invoice', q: '  acme  ' });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(path).toContain('q=acme');
    expect(path).not.toContain('q=%20%20acme');
  });

  it('?q= is emitted in legacy mode too (backend ignores it per D1)', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeOffsetEnvelope());
    await listRecords({ apiName: 'Invoice', q: 'acme', legacy: 'offset' });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(path).toContain('q=acme');
    expect(path).toContain('legacy=offset');
  });

  it('returns the cursor envelope shape (has nextCursor, no page)', async () => {
    const cursorEnv = makeCursorEnvelope();
    vi.mocked(backServerFetch).mockResolvedValueOnce(cursorEnv);
    const result = await listRecords({ apiName: 'Invoice', limit: 20 });
    expect(result).toEqual(cursorEnv);
    expect('nextCursor' in result).toBe(true);
    expect('page' in result).toBe(false);
  });

  it('returns the offset envelope shape (has page, no nextCursor)', async () => {
    const offsetEnv = makeOffsetEnvelope();
    vi.mocked(backServerFetch).mockResolvedValueOnce(offsetEnv);
    const result = await listRecords({
      apiName: 'Invoice',
      page: 1,
      pageSize: 20,
      legacy: 'offset',
    });
    expect(result).toEqual(offsetEnv);
    expect('page' in result).toBe(true);
    expect('nextCursor' in result).toBe(false);
  });

  it('threads all five new params together (limit + cursor + q + sort + filter)', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({
      apiName: 'Invoice',
      limit: 50,
      cursor: 'eyJ2Ijox',
      q: 'acme',
      sort: ['-Name'],
      filter: { Status: 'open' },
    });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(path).toContain('limit=50');
    expect(path).toContain('cursor=eyJ2Ijox');
    expect(path).toContain('q=acme');
    expect(path).toContain('sort=-Name');
    expect(path).toContain('filter%5BStatus%5D=open');
  });
});
