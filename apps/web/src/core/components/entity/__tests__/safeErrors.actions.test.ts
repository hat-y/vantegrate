// @vitest-environment node
// A permission check that could not be made is not a refusal.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CustomObjectError } from '@/core/types/customObjects';

vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ get: () => ({ value: 'token' }) })),
}));
vi.mock('@/core/lib/customObjectsClient', () => ({ createRecord: vi.fn(), patchRecord: vi.fn() }));
vi.mock('@/core/lib/permissions/requireCapability', () => ({ requireCapability: vi.fn() }));
vi.mock('@/core/lib/permissions/fetchEffectiveGrants', () => ({ fetchEffectiveGrants: vi.fn() }));

const { createRecord, patchRecord } = await import('@/core/lib/customObjectsClient');
const { requireCapability } = await import('@/core/lib/permissions/requireCapability');
const { fetchEffectiveGrants } = await import('@/core/lib/permissions/fetchEffectiveGrants');
const { submitEntityAction } = await import('../EntityForm.actions');
const { inlinePatchRecordAction } = await import('../InlineEdit.actions');

function customerForm(): FormData {
  const fd = new FormData();
  fd.set('objectKey', 'Customer');
  fd.set('mode', 'create');
  fd.set('slug', 'customers');
  fd.set('redirect', 'false');
  fd.set('Name', 'Ana');
  return fd;
}

const inline = { apiName: 'Customer', recordId: 'r1', fieldApiName: 'Name', value: 'Ana' };
const meFails = (status: number) =>
  vi.mocked(fetchEffectiveGrants).mockRejectedValue(Object.assign(new Error('me'), { status }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireCapability).mockRejectedValue(
    new CustomObjectError(403, 'FORBIDDEN', 'No tenes permisos para crear en este objeto.'),
  );
});

describe('denied because the permissions could not be read', () => {
  it('create says so, and still does not write', async () => {
    meFails(500);
    const result = await submitEntityAction({ kind: 'idle' }, customerForm());
    expect(result).toEqual({
      kind: 'error',
      error: 'No se pudieron cargar tus permisos. Intentá de nuevo.',
    });
    expect(createRecord).not.toHaveBeenCalled();
  });

  it('inline edit says so, and still does not write', async () => {
    meFails(503);
    const result = await inlinePatchRecordAction(inline);
    expect(result).toMatchObject({
      kind: 'error',
      message: 'No se pudieron cargar tus permisos. Intentá de nuevo.',
    });
    expect(patchRecord).not.toHaveBeenCalled();
  });

  it('a readable permission list keeps the refusal', async () => {
    vi.mocked(fetchEffectiveGrants).mockResolvedValue([]);
    const result = await submitEntityAction({ kind: 'idle' }, customerForm());
    expect(result).toMatchObject({ kind: 'error', error: expect.stringMatching(/no tenés permiso/i) });
    expect(createRecord).not.toHaveBeenCalled();
  });
});
