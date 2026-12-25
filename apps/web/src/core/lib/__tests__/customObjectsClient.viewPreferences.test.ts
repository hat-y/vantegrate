// @vitest-environment node
// ---------------------------------------------------------------------------
// customObjectsClient.viewPreferences.test.ts — exercises the view preferences
// API wrappers (PR3b WU-9).
//
// REQ-FE-VIEW-001 (GET wrapper).
// REQ-FE-VIEW-002 (PATCH wrapper with If-Match header).
// REQ-FE-VIEW-003 (POST wrapper for auto-create).
//
// The tests mock backServerFetch and assert (a) the URL path, (b) the
// outgoing method + headers, and (c) the decoded payload shape.
// ---------------------------------------------------------------------------

import { BackendError } from '@/core/lib/errors/userError';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/core/lib/backServerFetch', () => ({
  backServerFetch: vi.fn(),
}));

import { backServerFetch } from '@/core/lib/backServerFetch';
import {
  listViewPreferences,
  createViewPreference,
  patchViewPreference,
  deleteViewPreference,
} from '../viewPreferencesClient';
import type { ViewPreferenceDTO } from '@/core/types/viewPreferences';

beforeEach(() => {
  vi.clearAllMocks();
});

function makeView(overrides: Partial<ViewPreferenceDTO> = {}): ViewPreferenceDTO {
  return {
    id: overrides.id ?? 'view-1',
    userId: overrides.userId ?? 'user-1',
    objectApiName: overrides.objectApiName ?? 'Order',
    columns: overrides.columns ?? ['Name'],
    filters: overrides.filters ?? { logic: 'and', clauses: [] },
    version: overrides.version ?? 1,
    sort: overrides.sort ?? [{ field: 'Name', direction: 'asc' }],
    density: overrides.density ?? 'comfortable',
    pageSize: overrides.pageSize ?? 20,
    isDefault: overrides.isDefault ?? true,
    savedByPerson: true,
    createdAt: overrides.createdAt ?? '2026-01-01T00:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-01-02T00:00:00.000Z',
  };
}

describe('viewPreferencesClient.listViewPreferences', () => {
  it('GETs /api/objects/:apiName/views and unwraps {items}', async () => {
    const views = [makeView(), makeView({ id: 'view-2', isDefault: false })];
    vi.mocked(backServerFetch).mockResolvedValueOnce({ items: views });

    const out = await listViewPreferences('Order');
    expect(out).toHaveLength(2);
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(String(path)).toBe('/objects/Order/views');
  });

  it('accepts a bare-array payload (defensive)', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce([makeView()]);
    const out = await listViewPreferences('Order');
    expect(out).toHaveLength(1);
  });

  it('returns [] on 404 (no view preferences yet)', async () => {
    vi.mocked(backServerFetch).mockRejectedValueOnce(
      new BackendError(404, {}),
    );
    const out = await listViewPreferences('Order');
    expect(out).toEqual([]);
  });

  it('throws CustomObjectError on 5xx', async () => {
    vi.mocked(backServerFetch).mockRejectedValueOnce(
      new BackendError(502, { message: 'bad gateway' }),
    );
    await expect(listViewPreferences('Order')).rejects.toThrow('No se pudo contactar el servidor. Intentá de nuevo.');
  });

  it('encodes the apiName in the URL', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce({ items: [] });
    await listViewPreferences('Order__c');
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(String(path)).toBe('/objects/Order__c/views');
  });
});

describe('viewPreferencesClient.createViewPreference', () => {
  it('POSTs /api/objects/:apiName/views with JSON body', async () => {
    const created = makeView();
    vi.mocked(backServerFetch).mockResolvedValueOnce(created);

    const payload = {
      columns: ['Name', 'Status'],
      filters: { logic: 'and' as const, clauses: [] },
      sort: [{ field: 'Name', direction: 'asc' as const }],
    };
    const out = await createViewPreference('Order', payload);
    expect(out).toBe(created);
    const [path, init] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(String(path)).toBe('/objects/Order/views');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual(payload);
  });
});

describe('viewPreferencesClient.patchViewPreference', () => {
  it('PATCHes /api/objects/:apiName/views/:id with If-Match header', async () => {
    const patched = makeView({ updatedAt: '2026-02-01T00:00:00.000Z' });
    vi.mocked(backServerFetch).mockResolvedValueOnce(patched);

    const out = await patchViewPreference(
      'Order',
      'view-1',
      { columns: ['Name', 'Amount'] },
      7,
    );
    expect(out).toBe(patched);
    const [path, init] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(String(path)).toBe('/objects/Order/views/view-1');
    expect(init?.method).toBe('PATCH');
    const headers = init?.headers as Record<string, string>;
    // Rust compares a strong quoted `version` ETag (views.rs check_if_match).
    expect(headers['If-Match']).toBe('"7"');
    expect(JSON.parse(String(init?.body))).toEqual({
      columns: ['Name', 'Amount'],
    });
  });

  it('encodes the view id in the URL', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(makeView());
    await patchViewPreference('Order', 'view with space', { columns: ['Name'] }, 1);
    const [path] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(String(path)).toBe('/objects/Order/views/view%20with%20space');
  });
});

describe('viewPreferencesClient.deleteViewPreference', () => {
  it('DELETEs /api/objects/:apiName/views/:id', async () => {
    vi.mocked(backServerFetch).mockResolvedValueOnce(undefined);
    await deleteViewPreference('Order', 'view-1');
    const [path, init] = vi.mocked(backServerFetch).mock.calls[0]!;
    expect(String(path)).toBe('/objects/Order/views/view-1');
    expect(init?.method).toBe('DELETE');
  });
});
