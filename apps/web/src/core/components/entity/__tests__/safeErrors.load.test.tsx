// @vitest-environment jsdom
// A failed load is never an empty list, a zero count or a refusal.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BackendError } from '@/core/lib/errors/userError';
import { CustomObjectError } from '@/core/types/customObjects';

const listRecords = vi.fn();
const fetchEffectiveGrants = vi.fn();
const refresh = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('next/headers', () => ({ cookies: vi.fn(async () => ({ get: () => ({ value: 't' }) })) }));
vi.mock('@/core/lib/permissions/fetchEffectiveGrants', () => ({ fetchEffectiveGrants }));
vi.mock('@/core/lib/customObjectsClient', () => ({
  listFields: vi.fn(async () => []),
  getRecord: vi.fn(async () => null),
  listRecords,
  hydrateLookupFieldOptions: vi.fn(async () => ({})),
}));
vi.mock('@/core/lib/viewPreferencesClient', () => ({ listViewPreferences: vi.fn(async () => []) }));
vi.mock('@/core/lib/registry/objectLabels', () => ({ resolveObjectLabelInfo: vi.fn(async () => ({})) }));
vi.mock('@/core/lib/registry/loadRelatedLists', () => ({ loadRelatedListsForRecord: vi.fn(async () => []) }));
vi.mock('@/core/lib/permissions/resolveTablePermissions', () => ({
  resolveTablePermissions: vi.fn(async () => ({
    apiName: 'Customer', canRead: false, canCreate: false, canEdit: false, canDelete: false,
    profile: 'user', grants: [],
  })),
}));

const { EntityScreenBody } = await import('../EntityScreen');
const { default: EntityList } = await import('../EntityList');

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('record screen when permissions could not be read', () => {
  it('says so with Reintentar instead of «Sin permisos»', async () => {
    fetchEffectiveGrants.mockRejectedValue(Object.assign(new Error('me'), { status: 500 }));
    render(await EntityScreenBody({ objectKey: 'Customer', slug: 'customers', recordId: 'r1' }));
    expect(screen.getByRole('alert').textContent).toContain('No se pudieron cargar tus permisos');
    expect(screen.queryByText(/Sin permisos/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(refresh).toHaveBeenCalled();
  });
});

describe('list when the unsorted retry also fails', () => {
  it('propagates the server failure instead of showing an empty list', async () => {
    listRecords
      .mockRejectedValueOnce(new CustomObjectError(422, 'INVALID_SORT_KEY', 'x'))
      .mockRejectedValue(new BackendError(503));
    await expect(EntityList({ objectKey: 'Customer', slug: 'customers' })).rejects.toBeInstanceOf(BackendError);
  });
});
