// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mock next/headers so backServerFetch can read cookies.
// ---------------------------------------------------------------------------

vi.mock('next/headers', () => ({
  cookies: vi.fn(() =>
    Promise.resolve({ get: vi.fn(() => ({ value: 'test-token' })) }),
  ),
}));

import {
  listRecords,
  getRecord,
  createRecord,
  patchRecord,
} from '@/custom/lib/customObjectsClient';

import { CustomObjectError } from '@/custom/types/customObjects';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('customObjectsClient', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.BACK_URL = 'http://localhost:3001';
    fetchSpy = vi.fn(async () => {
      return new Response(JSON.stringify({ items: [], total: 0, page: 1, pageSize: 20 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function lastUrl(): string {
    return (fetchSpy.mock.calls[0]?.[0] as string) ?? '';
  }

  function lastBody(): string {
    return (fetchSpy.mock.calls[0]?.[1] as RequestInit)?.body as string ?? '';
  }

  // Case 1: listRecords URL composition
  it('builds listRecords URL with page, pageSize, filter, sort', async () => {
    await listRecords({
      apiName: 'Customer',
      page: 1,
      pageSize: 20,
      legacy: 'offset',
      filter: { status: 'activo', familyId: 'fam-1' },
      sort: ['-created_at', 'name'],
    });

    const url = lastUrl();
    expect(url).toContain('/objects/Customer/records');
    expect(url).toContain('page=1');
    expect(url).toContain('pageSize=20');
    expect(url).toContain('filter%5Bstatus%5D=activo');
    expect(url).toContain('filter%5BfamilyId%5D=fam-1');
    expect(url).toContain('sort=-created_at%2Cname');
  });

  // Case 2: __c stripping in filter keys
  it('strips __c suffix from filter keys', async () => {
    await listRecords({
      apiName: 'Customer',
      filter: { status__c: 'activo' },
    });

    const url = lastUrl();
    expect(url).toContain('filter%5Bstatus%5D=activo');
    expect(url).not.toContain('status__c');
  });

  // Case 3: apiName in URL path for custom object preserves __c
  it('preserves __c suffix in the URL path for custom objects', async () => {
    await listRecords({
      apiName: 'Invoice__c',
      page: 1,
      pageSize: 50,
      legacy: 'offset',
    });

    const url = lastUrl();
    expect(url).toContain('/objects/Invoice__c/records');
  });

  // Case 4: reserved-key stripping on createRecord
  it('strips reserved keys from createRecord payload client-side', async () => {
    await createRecord({
      apiName: 'Customer',
      data: { Name: 'ACME', id: 'fake', created_at: '2024-01-01' },
    });

    const parsed = JSON.parse(lastBody());
    expect(parsed.data).toEqual({ Name: 'ACME' });
    expect(parsed.data).not.toHaveProperty('id');
    expect(parsed.data).not.toHaveProperty('created_at');
  });

  // Case 5: apiName normalization on createRecord (strip __c from data keys)
  it('normalizes data keys by stripping terminal __c', async () => {
    await createRecord({
      apiName: 'Customer__c',
      data: { Name__c: 'ACME', email__c: 'a@b.c' },
    });

    const parsed = JSON.parse(lastBody());
    expect(parsed.data).toEqual({ Name: 'ACME', email: 'a@b.c' });
  });

  // Case 6: EMPTY_PATCH thrown client-side before HTTP call
  it('throws EMPTY_PATCH client-side on patchRecord with empty data', async () => {
    await expect(
      patchRecord({ apiName: 'Customer', recordId: 'rec-1', data: {} }),
    ).rejects.toThrow(CustomObjectError);

    try {
      await patchRecord({ apiName: 'Customer', recordId: 'rec-1', data: {} });
    } catch (e) {
      expect(e).toBeInstanceOf(CustomObjectError);
      expect((e as CustomObjectError).code).toBe('EMPTY_PATCH');
      expect((e as CustomObjectError).statusCode).toBe(400);
    }
    // fetch should NOT have been called
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // Case 7: error decoder — RESERVED_FIELD envelope
  it('decodes RESERVED_FIELD error envelope into CustomObjectError', async () => {
    // Override the default stub with one that returns a 400
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(
          JSON.stringify({
            statusCode: 400,
            error: 'Validation',
            message: 'Campo reservado.',
            code: 'RESERVED_FIELD',
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    await expect(
      createRecord({ apiName: 'Customer', data: { id: 'fake' } }),
    ).rejects.toThrow(CustomObjectError);

    try {
      await createRecord({ apiName: 'Customer', data: { id: 'fake' } });
    } catch (e) {
      expect(e).toBeInstanceOf(CustomObjectError);
      expect((e as CustomObjectError).code).toBe('RESERVED_FIELD');
      expect((e as CustomObjectError).statusCode).toBe(400);
    }
  });

  // Case 8: getRecord builds correct URL path with recordId
  it('builds correct URL path for getRecord with recordId', async () => {
    await getRecord({ apiName: 'Customer', recordId: 'rec-99' });

    const url = lastUrl();
    expect(url).toContain('/objects/Customer/records/rec-99');
  });
});
