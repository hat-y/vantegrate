// @vitest-environment node
//
// Tests for the admin server actions (createFieldAction, disableFieldAction,
// restoreFieldAction, listAdminFieldsAction, disableObjectAction, restoreObjectAction).
//
// We mock the underlying customObjectsAdmin module so the validation logic in
// the action layer is exercised independently from the wire-format layer.

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { CustomObjectError } from '@/custom/types/customObjects';

const listAdminFieldsService = vi.fn();
const createFieldService = vi.fn();
const disableFieldService = vi.fn();
const restoreFieldService = vi.fn();
const disableObjectService = vi.fn();
const restoreObjectService = vi.fn();

vi.mock('@/custom/lib/customObjectsAdmin', () => ({
  listAdminFieldsService: (...args: unknown[]) => listAdminFieldsService(...args),
  createFieldService: (...args: unknown[]) => createFieldService(...args),
  disableFieldService: (...args: unknown[]) => disableFieldService(...args),
  restoreFieldService: (...args: unknown[]) => restoreFieldService(...args),
  disableObjectService: (...args: unknown[]) => disableObjectService(...args),
  restoreObjectService: (...args: unknown[]) => restoreObjectService(...args),
}));

const {
  listAdminFieldsAction,
  createFieldAction,
  disableFieldAction,
  restoreFieldAction,
  disableObjectAction,
  restoreObjectAction,
} = await import('../actions');

beforeEach(() => {
  vi.clearAllMocks();
});

describe('listAdminFieldsAction', () => {
  it('returns fields from the server-side admin client', async () => {
    const fields = [{ id: 'f-1', apiName: 'websiteUrl', kind: 'link' }];
    listAdminFieldsService.mockResolvedValueOnce(fields);

    const result = await listAdminFieldsAction({ apiName: 'Customer' });

    expect(result).toEqual({ ok: true, value: fields });
    expect(listAdminFieldsService).toHaveBeenCalledWith('Customer');
  });

  it('rejects a missing object before calling the server-side admin client', async () => {
    const result = await listAdminFieldsAction({ apiName: ' ' });

    expect(result).toEqual({
      ok: false,
      error: 'Falta el objeto.',
      code: 'VALIDATION_ERROR',
    });
    expect(listAdminFieldsService).not.toHaveBeenCalled();
  });
});

describe('createFieldAction', () => {
  const valid = {
    apiName: 'Customer',
    field: { apiName: 'websiteUrl', label: 'Sitio web', kind: 'link' },
  };

  it('returns the created field on success', async () => {
    const created = { id: 'f-1', kind: 'link' };
    createFieldService.mockResolvedValueOnce(created);
    const result = await createFieldAction(valid);
    expect(result).toEqual({ ok: true, value: created });
  });

  it('rejects unknown kinds before reaching the client', async () => {
    const result = await createFieldAction({
      apiName: 'Customer',
      field: { apiName: 'x', label: 'X', kind: 'made-up' },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('UNKNOWN_FIELD_KIND');
    expect(createFieldService).not.toHaveBeenCalled();
  });

  it('accepts image and link as valid kinds', async () => {
    createFieldService.mockResolvedValueOnce({ id: 'f-1', kind: 'image' });
    const r = await createFieldAction({
      apiName: 'Customer',
      field: { apiName: 'photoUrl', label: 'Imagen', kind: 'image' },
    });
    expect(r.ok).toBe(true);
    expect(createFieldService).toHaveBeenCalledWith(
      'Customer',
      expect.objectContaining({ kind: 'image' }),
    );
  });

  it('rejects empty apiName / label', async () => {
    const r1 = await createFieldAction({ apiName: 'Customer', field: { apiName: '', label: 'L', kind: 'text' } });
    const r2 = await createFieldAction({ apiName: 'Customer', field: { apiName: 'x', label: '', kind: 'text' } });
    expect(r1.ok).toBe(false);
    expect(r2.ok).toBe(false);
    expect(createFieldService).not.toHaveBeenCalled();
  });

  it('rejects malformed apiName that does not start with a letter', async () => {
    const result = await createFieldAction({
      apiName: 'Customer',
      field: { apiName: '1bad', label: 'L', kind: 'text' },
    });
    expect(result.ok).toBe(false);
    expect(createFieldService).not.toHaveBeenCalled();
  });

  it('rejects when apiName contains invalid characters', async () => {
    const result = await createFieldAction({
      apiName: 'Customer',
      field: { apiName: 'a-b', label: 'L', kind: 'text' },
    });
    expect(result.ok).toBe(false);
  });

  it('rejects lookup fields without a related object', async () => {
    const result = await createFieldAction({
      apiName: 'Order',
      field: { apiName: 'customerId', label: 'Cliente', kind: 'lookup' },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('LOOKUP_TARGET_REQUIRED');
    expect(createFieldService).not.toHaveBeenCalled();
  });

  it('forwards lookup config.objectApiName to the service', async () => {
    createFieldService.mockResolvedValueOnce({ id: 'f-1', kind: 'lookup' });
    const r = await createFieldAction({
      apiName: 'Order',
      field: {
        apiName: 'customerId',
        label: 'Cliente',
        kind: 'lookup',
        config: { objectApiName: 'Customer' },
      },
    });
    expect(r.ok).toBe(true);
    expect(createFieldService).toHaveBeenCalledWith(
      'Order',
      expect.objectContaining({
        kind: 'lookup',
        config: { objectApiName: 'Customer' },
      }),
    );
  });

  it('decodes CustomObjectError from the client', async () => {
    createFieldService.mockRejectedValueOnce(
      new CustomObjectError(409, 'FIELD_ALREADY_EXISTS', 'ya existe'),
    );
    const r = await createFieldAction(valid);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('FIELD_ALREADY_EXISTS');
  });
});

describe('disableFieldAction / restoreFieldAction', () => {
  it('disableFieldAction delegates with apiName+fieldId', async () => {
    disableFieldService.mockResolvedValueOnce(undefined);
    const r = await disableFieldAction({ apiName: 'Customer', fieldId: 'f-1' });
    expect(r.ok).toBe(true);
    expect(disableFieldService).toHaveBeenCalledWith('Customer', 'f-1');
  });

  it('restoreFieldAction delegates with apiName+fieldId', async () => {
    restoreFieldService.mockResolvedValueOnce(undefined);
    const r = await restoreFieldAction({ apiName: 'Customer', fieldId: 'f-1' });
    expect(r.ok).toBe(true);
    expect(restoreFieldService).toHaveBeenCalledWith('Customer', 'f-1');
  });

  it('restoreFieldAction refuses invalid input', async () => {
    const r = await restoreFieldAction({ apiName: 'Customer', fieldId: '' });
    expect(r.ok).toBe(false);
    expect(restoreFieldService).not.toHaveBeenCalled();
  });

  it('decodes a CustomObjectError from the client', async () => {
    restoreFieldService.mockRejectedValueOnce(
      new CustomObjectError(404, 'FIELD_NOT_FOUND', 'no encontrado'),
    );
    const r = await restoreFieldAction({ apiName: 'Customer', fieldId: 'f-1' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('FIELD_NOT_FOUND');
  });
});

describe('disableObjectAction / restoreObjectAction', () => {
  it('disableObjectAction delegates with apiName', async () => {
    disableObjectService.mockResolvedValueOnce(undefined);
    const r = await disableObjectAction({ apiName: 'Customer' });
    expect(r.ok).toBe(true);
    expect(disableObjectService).toHaveBeenCalledWith('Customer');
  });

  it('restoreObjectAction delegates with apiName', async () => {
    restoreObjectService.mockResolvedValueOnce(undefined);
    const r = await restoreObjectAction({ apiName: 'Customer' });
    expect(r.ok).toBe(true);
    expect(restoreObjectService).toHaveBeenCalledWith('Customer');
  });

  it('rejects non-string apiName', async () => {
    const r = await disableObjectAction({ apiName: undefined as unknown as string });
    expect(r.ok).toBe(false);
  });
});
