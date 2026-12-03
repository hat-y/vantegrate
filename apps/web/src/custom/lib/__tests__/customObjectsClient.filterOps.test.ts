// @vitest-environment node
// ---------------------------------------------------------------------------
// customObjectsClient.filterOps.test.ts — exercises buildListQuery's operator
// encoding matrix (PR3b WU-4).
//
// REQ-FE-FILTER-001..005 (filter URL round-tripping per operator).
// REQ-LIST-FILTER-OP-001..010 (PR1 non-regression; the matrix below matches
//   the backend's operator surface exactly).
//
// The frontend's filter input is `Record<string, unknown>` where the key
// itself encodes the operator (e.g. `Email__like`). This test pins that
// contract so future refactors do not regress it.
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
  return { items: [], nextCursor: null, pageSize: 20 };
}

/** Extract just the querystring portion of a fetch path (decoded). */
function querystring(path: string): string {
  const idx = path.indexOf('?');
  return idx >= 0 ? decodeURIComponent(path.slice(idx + 1)) : '';
}

/** Sort all `filter[...]` entries alphabetically for stable assertion. */
function filterEntries(qs: string): string[] {
  return qs
    .split('&')
    .filter((p) => p.startsWith('filter['))
    .sort();
}

describe('listRecords filter operator encoding (PR3b WU-4)', () => {
  // ----- Text / Email -------------------------------------------------------

  it('text/email `__like` emits `filter[<apiName>__like]=<value>`', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({ apiName: 'Invoice', filter: { Email__like: 'acme' } });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(filterEntries(querystring(String(path)))).toEqual([
      'filter[Email__like]=acme',
    ]);
  });

  // ----- Number operators ---------------------------------------------------

  it('number `__gt` emits `filter[<apiName>__gt]=<value>`', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({ apiName: 'Invoice', filter: { Amount__gt: 100 } });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(filterEntries(querystring(String(path)))).toEqual([
      'filter[Amount__gt]=100',
    ]);
  });

  it('number `__lt` emits `filter[<apiName>__lt]=<value>`', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({ apiName: 'Invoice', filter: { Amount__lt: 500 } });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(filterEntries(querystring(String(path)))).toEqual([
      'filter[Amount__lt]=500',
    ]);
  });

  it('number `__gte` emits `filter[<apiName>__gte]=<value>`', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({ apiName: 'Invoice', filter: { Amount__gte: 100 } });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(filterEntries(querystring(String(path)))).toEqual([
      'filter[Amount__gte]=100',
    ]);
  });

  it('number `__lte` emits `filter[<apiName>__lte]=<value>`', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({ apiName: 'Invoice', filter: { Amount__lte: 500 } });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(filterEntries(querystring(String(path)))).toEqual([
      'filter[Amount__lte]=500',
    ]);
  });

  // ----- Between + In -------------------------------------------------------

  it('number `__between` with tuple emits comma-separated `min,max`', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({
      apiName: 'Invoice',
      filter: { Amount__between: [100, 500] },
    });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(filterEntries(querystring(String(path)))).toEqual([
      'filter[Amount__between]=100,500',
    ]);
  });

  it('picklist `__in` with array emits comma-separated values', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({
      apiName: 'Invoice',
      filter: { Status__in: ['active', 'draft'] },
    });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(filterEntries(querystring(String(path)))).toEqual([
      'filter[Status__in]=active,draft',
    ]);
  });

  // ----- Bare equality (legacy) --------------------------------------------

  it('bare equality (legacy) emits `filter[<apiName>]=<value>` (no operator)', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({ apiName: 'Invoice', filter: { Status: 'active' } });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(filterEntries(querystring(String(path)))).toEqual([
      'filter[Status]=active',
    ]);
  });

  // ----- __null -------------------------------------------------------------

  it('`__null` with boolean emits `filter[<apiName>__null]=true|false`', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({ apiName: 'Invoice', filter: { Deleted__null: true } });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(filterEntries(querystring(String(path)))).toEqual([
      'filter[Deleted__null]=true',
    ]);
  });

  // ----- Mixed operators + bare coexist ------------------------------------

  it('mixed: bare + operator-suffixed keys coexist in one request', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({
      apiName: 'Invoice',
      filter: {
        Email__like: 'acme',
        Status: 'active',
        Amount__gt: 100,
      },
    });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(filterEntries(querystring(String(path)))).toEqual([
      'filter[Amount__gt]=100',
      'filter[Email__like]=acme',
      'filter[Status]=active',
    ]);
  });

  // ----- Custom field name with __c suffix ---------------------------------

  it('custom field (`__c` suffix) with operator is normalized', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({
      apiName: 'Invoice',
      filter: { LeadSource__c__like: 'web' },
    });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    // The __c suffix is stripped to match the backend's stored-form convention.
    expect(filterEntries(querystring(String(path)))).toEqual([
      'filter[LeadSource__like]=web',
    ]);
  });

  // ----- No filter ---------------------------------------------------------

  it('no filter emits no `filter[...]` entries', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({ apiName: 'Invoice' });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(querystring(String(path))).not.toContain('filter[');
  });

  // ----- Date operators -----------------------------------------------------

  it('date `__eq` (default) emits `filter[<apiName>__eq]=<ISO date>`', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({
      apiName: 'Invoice',
      filter: { CloseDate__eq: '2026-12-31' },
    });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(filterEntries(querystring(String(path)))).toEqual([
      'filter[CloseDate__eq]=2026-12-31',
    ]);
  });

  it('date `__between` with tuple emits `filter[<apiName>__between]=start,end`', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({
      apiName: 'Invoice',
      filter: { CloseDate__between: ['2026-01-01', '2026-12-31'] },
    });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(filterEntries(querystring(String(path)))).toEqual([
      'filter[CloseDate__between]=2026-01-01,2026-12-31',
    ]);
  });

  // ----- Boolean / picklist __eq (REQ-FE-FILTER-005) -----------------------

  it('boolean `__eq` emits `filter[<apiName>__eq]=true|false`', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeCursorEnvelope());
    await listRecords({
      apiName: 'Invoice',
      filter: { IsActive__eq: 'true' },
    });
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(filterEntries(querystring(String(path)))).toEqual([
      'filter[IsActive__eq]=true',
    ]);
  });
});
