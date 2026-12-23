// @vitest-environment jsdom
// A failed load is never an empty list, a zero count or a refusal.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BackendError } from '@/core/lib/errors/userError';
import { CustomObjectError } from '@/core/types/customObjects';

const listRecords = vi.fn();
const getRecord = vi.fn();
const fetchEffectiveGrants = vi.fn();
const refresh = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
  notFound: () => {
    throw new Error('NOT_FOUND_SCREEN');
  },
}));
vi.mock('next/headers', () => ({ cookies: vi.fn(async () => ({ get: () => ({ value: 't' }) })) }));
vi.mock('@/core/lib/permissions/fetchEffectiveGrants', () => ({ fetchEffectiveGrants }));
vi.mock('@/core/lib/customObjectsClient', () => ({
  listFields: vi.fn(async () => []),
  getRecord,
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
const { permissionFailure } = await import('../permissionFailure');
const { default: EntityList } = await import('../EntityList');

beforeEach(() => {
  vi.clearAllMocks();
  getRecord.mockResolvedValue(null);
});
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

describe('permissionFailure', () => {
  it.each([
    [403, null],
    [401, 'Tu sesión venció. Iniciá sesión de nuevo.'],
    [500, 'No se pudieron cargar tus permisos. Intentá de nuevo.'],
  ])('a %s reading the grants says %s', async (status, text) => {
    fetchEffectiveGrants.mockRejectedValue(Object.assign(new Error('me'), { status }));
    expect(await permissionFailure()).toBe(text);
  });
});

describe('record that does not load', () => {
  beforeEach(async () => {
    const { resolveTablePermissions } = await import('@/core/lib/permissions/resolveTablePermissions');
    vi.mocked(resolveTablePermissions).mockResolvedValue({
      apiName: 'Customer', canRead: true, canCreate: false, canEdit: false, canDelete: false,
      profile: 'user', grants: ['customers:read'],
    });
  });
  const open = () => EntityScreenBody({ objectKey: 'Customer', slug: 'customers', recordId: 'r1' });

  it('opens the not-found screen when it does not exist', async () => {
    getRecord.mockRejectedValue(new CustomObjectError(404, 'RECORD_NOT_FOUND', 'x'));
    await expect(open()).rejects.toThrow('NOT_FOUND_SCREEN');
  });

  it('is a failure, not a missing record, when the server fails', async () => {
    const failure = new CustomObjectError(500, 'INTERNAL_ERROR', 'x');
    getRecord.mockRejectedValue(failure);
    await expect(open()).rejects.toBe(failure);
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
