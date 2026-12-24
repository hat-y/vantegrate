// @vitest-environment node
// ---------------------------------------------------------------------------
// viewPreferencesClient.rust.test.ts — the server-side views client against a
// fake Rust backend (typeshare-shaped ViewDto payloads). Only global fetch is
// faked; the real backServerFetch / backendFetch stack runs.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => {
    throw new Error('outside a request scope');
  },
}));

import {
  listViewPreferences,
  createViewPreference,
  patchViewPreference,
} from '../viewPreferencesClient';
import { CustomObjectError } from '@/core/types/customObjects';
import type { ViewDto } from '@vantegrate/api-types';

function viewDto(overrides: Partial<ViewDto> = {}): ViewDto {
  return {
    id: '0190a000-0000-7000-8000-000000000001',
    userId: '0190a000-0000-7000-8000-0000000000aa',
    objectApiName: 'Order__c',
    columns: ['Name'],
    filters: { logic: 'and', clauses: [] },
    sort: [],
    density: 'comfortable',
    pageSize: 20,
    isDefault: true,
    savedByPerson: true,
    version: 3,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
    ...overrides,
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  process.env.BACK_URL = 'http://backend.test';
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('viewPreferencesClient against the Rust API', () => {
  it('PATCH sends the quoted version as If-Match, method PATCH, on /api/v1', async () => {
    fetchMock.mockResolvedValueOnce(json(200, viewDto({ version: 8 })));

    const out = await patchViewPreference(
      'Order__c',
      'view-1',
      { columns: ['Name', 'Status'] },
      7,
    );

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('http://backend.test/api/v1/objects/Order__c/views/view-1');
    expect((init as RequestInit).method).toBe('PATCH');
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers['If-Match']).toBe('"7"');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      columns: ['Name', 'Status'],
    });
    expect(out.version).toBe(8);
  });

  it('never uses PUT for any write', async () => {
    fetchMock.mockImplementation(async () => json(200, viewDto()));
    await createViewPreference('Order__c', {
      columns: ['Name'],
      filters: { logic: 'and', clauses: [] },
      sort: [],
    });
    await patchViewPreference('Order__c', 'v', { density: 'compact' }, 1);
    const methods = fetchMock.mock.calls.map((c) => (c[1] as RequestInit).method);
    expect(methods).toEqual(['POST', 'PATCH']);
  });

  it('lists the typeshare {items} envelope with versions', async () => {
    fetchMock.mockResolvedValueOnce(
      json(200, { items: [viewDto({ version: 2 }), viewDto({ id: 'b', version: 5, isDefault: false })] }),
    );
    const out = await listViewPreferences('Order__c');
    expect(out.map((v) => v.version)).toEqual([2, 5]);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      'http://backend.test/api/v1/objects/Order__c/views',
    );
  });

  it('surfaces 412 PRECONDITION_FAILED as a CustomObjectError', async () => {
    fetchMock.mockResolvedValueOnce(
      json(412, { code: 'PRECONDITION_FAILED', message: 'If-Match does not match' }),
    );
    const err = await patchViewPreference('Order__c', 'v', { density: 'compact' }, 1).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(CustomObjectError);
    expect((err as CustomObjectError).statusCode).toBe(412);
    expect((err as CustomObjectError).code).toBe('PRECONDITION_FAILED');
  });

  it('surfaces 409 VIEW_LIMIT_REACHED as a CustomObjectError', async () => {
    fetchMock.mockResolvedValueOnce(
      json(409, { code: 'VIEW_LIMIT_REACHED', message: 'limit' }),
    );
    const err = await createViewPreference('Order__c', {
      columns: ['Name'],
      filters: { logic: 'and', clauses: [] },
      sort: [],
    }).catch((e: unknown) => e);
    expect((err as CustomObjectError).statusCode).toBe(409);
    expect((err as CustomObjectError).code).toBe('VIEW_LIMIT_REACHED');
  });
});
