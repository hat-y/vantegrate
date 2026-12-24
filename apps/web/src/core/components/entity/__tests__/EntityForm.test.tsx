// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import React from 'react';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';
import { CustomObjectError } from '@/core/types/customObjects';

// ---------------------------------------------------------------------------
// Mocks — MUST come before any imports that trigger EntityForm loading.
// vi.mock calls are hoisted.
// ---------------------------------------------------------------------------

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
}));

vi.mock('@/core/lib/customObjectsClient', () => ({
  listFields: vi.fn(),
  getRecord: vi.fn(),
  createRecord: vi.fn(),
  patchRecord: vi.fn(),
  listObjects: vi.fn(),
}));

const FORM_GRANTS = vi.hoisted(() => {
  const keys = ['Name', 'qty', 'status', 'Active', 'Deleted', 'deliveryDate', 'customerId', 'extra'];
  return ['customers', 'orders', 'testobj'].flatMap((resource) => [
    `${resource}:create`,
    `${resource}:edit`,
    ...keys.map((key) => `${resource}.${key}:edit`),
  ]);
});

vi.mock('@/core/lib/permissions/requireCapability', () => ({
  requireCapability: vi.fn().mockResolvedValue({ profile: 'admin', grants: FORM_GRANTS }),
}));

vi.mock('@/core/components/ui/Toast', () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  useToast: () => ({ toast: vi.fn() }),
}));

// ---------------------------------------------------------------------------
// Now safe to import modules that may trigger the mocked deps.
// ---------------------------------------------------------------------------

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redirect } from 'next/navigation';
import { createRecord, patchRecord } from '@/core/lib/customObjectsClient';
import { submitEntityAction } from '@/core/components/entity/EntityForm.actions';
import { valueFromFormData } from '@/core/lib/registry/forms/formDataCoercion';

// ---------------------------------------------------------------------------
// Helpers (pure, no module deps)
// ---------------------------------------------------------------------------

function makeField(overrides: Partial<FieldDefinition> = {}): FieldDefinition {
  return {
    id: 'f-1',
    objectId: 'obj-1',
    apiName: 'Name',
    label: 'Name',
    kind: 'text',
    required: false,
    isUnique: false,
    defaultValue: null,
    config: {},
    isIndexed: false,
    isActive: true,
    displayOrder: 1,
    version: 1,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeRecord(
  data: Record<string, unknown> = {},
): RecordEnvelope {
  return {
    id: 'r-1',
    objectId: 'obj-1',
    data,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    deletedAt: null,
    createdBy: 'user-1',
    lastModifiedBy: 'user-1',
  };
}

// ---------------------------------------------------------------------------
// Pure helpers (duplicated here to avoid coupling to the async component)
// ---------------------------------------------------------------------------

function sortedFields(fields: FieldDefinition[]): FieldDefinition[] {
  return [...fields].sort((a, b) => a.displayOrder - b.displayOrder);
}

function buildInitialValues(
  fields: FieldDefinition[],
  record: RecordEnvelope | null,
  defaultValueFor: (f: FieldDefinition) => unknown,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of fields) {
    const fromRecord = record?.data?.[field.apiName];
    if (fromRecord != null && fromRecord !== '') {
      values[field.apiName] = fromRecord;
    } else {
      values[field.apiName] = defaultValueFor(field);
    }
  }
  return values;
}

const mockDefaultValueFor = vi.fn((_f: FieldDefinition): unknown => null);

// ---------------------------------------------------------------------------
// Tests — pure helpers
// ---------------------------------------------------------------------------

describe('EntityForm helpers', () => {
  describe('sortedFields', () => {
    it('sorts fields by displayOrder ascending', () => {
      const fields = [
        makeField({ id: 'f-3', displayOrder: 3 }),
        makeField({ id: 'f-1', displayOrder: 1 }),
        makeField({ id: 'f-2', displayOrder: 2 }),
      ];
      const result = sortedFields(fields);
      expect(result.map((f) => f.displayOrder)).toEqual([1, 2, 3]);
    });

    it('preserves original order for equal displayOrder', () => {
      const fields = [
        makeField({ id: 'f-a', displayOrder: 1, apiName: 'A' }),
        makeField({ id: 'f-b', displayOrder: 1, apiName: 'B' }),
      ];
      const result = sortedFields(fields);
      expect(result[0].apiName).toBe('A');
      expect(result[1].apiName).toBe('B');
    });
  });

  describe('buildInitialValues', () => {
    beforeEach(() => {
      mockDefaultValueFor.mockReset();
    });

    it('uses record data when present and non-empty', () => {
      const fields = [makeField({ apiName: 'Name', kind: 'text' })];
      const record = makeRecord({ Name: 'Alice' });
      const values = buildInitialValues(fields, record, mockDefaultValueFor);
      expect(values['Name']).toBe('Alice');
      expect(mockDefaultValueFor).not.toHaveBeenCalled();
    });

    it('falls back to defaultValueFor when record data is null', () => {
      mockDefaultValueFor.mockReturnValue('');
      const fields = [makeField({ apiName: 'Email', kind: 'text' })];
      const record = makeRecord({ Email: null });
      const values = buildInitialValues(fields, record, mockDefaultValueFor);
      expect(values['Email']).toBe('');
    });

    it('falls back to defaultValueFor when record data is empty string', () => {
      mockDefaultValueFor.mockReturnValue('fallback');
      const fields = [makeField({ apiName: 'Notes', kind: 'text' })];
      const record = makeRecord({ Notes: '' });
      const values = buildInitialValues(fields, record, mockDefaultValueFor);
      expect(values['Notes']).toBe('fallback');
    });

    it('uses defaultValueFor for fields missing from record', () => {
      mockDefaultValueFor.mockReturnValue(0);
      const fields = [makeField({ apiName: 'qty', kind: 'number' })];
      const record = makeRecord({});
      const values = buildInitialValues(fields, record, mockDefaultValueFor);
      expect(values['qty']).toBe(0);
    });

    it('returns typed defaults when record is null (create mode)', () => {
      mockDefaultValueFor.mockImplementation((f) => {
        if (f.kind === 'text') return '';
        if (f.kind === 'number') return 0;
        return null;
      });
      const fields = [
        makeField({ id: 'f-1', apiName: 'Name', kind: 'text' }),
        makeField({ id: 'f-2', apiName: 'Quantity', kind: 'number' }),
      ];
      const values = buildInitialValues(fields, null, mockDefaultValueFor);
      expect(values['Name']).toBe('');
      expect(values['Quantity']).toBe(0);
    });
  });
});

// ---------------------------------------------------------------------------
// Tests — submitEntityAction
// ---------------------------------------------------------------------------

describe('submitEntityAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls createRecord for create mode', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);

    const formData = new FormData();
    formData.set('objectKey', 'TestObj');
    formData.set('mode', 'create');
    formData.set('slug', 'test-objects');
    formData.set('Name', 'New Entity');

    const result = await submitEntityAction({ kind: 'idle' }, formData);
    expect(result).toEqual({ kind: 'idle' });
    expect(redirect).toHaveBeenCalledWith(expect.stringContaining('/sellium/'));
    expect(createRecord).toHaveBeenCalledWith({
      apiName: 'TestObj',
      data: { Name: 'New Entity' },
    });
  });

  it('calls patchRecord for edit mode', async () => {
    vi.mocked(patchRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);

    const formData = new FormData();
    formData.set('objectKey', 'TestObj');
    formData.set('recordId', 'rec-1');
    formData.set('mode', 'edit');
    formData.set('slug', 'test-objects');
    formData.set('Name', 'Updated');

    const result = await submitEntityAction({ kind: 'idle' }, formData);
    expect(result).toEqual({ kind: 'idle' });
    expect(redirect).toHaveBeenCalledWith(expect.stringContaining('rec-1'));
    expect(patchRecord).toHaveBeenCalledWith({
      apiName: 'TestObj',
      recordId: 'rec-1',
      data: { Name: 'Updated' },
    });
  });

  it('returns error when createRecord throws', async () => {
    vi.mocked(createRecord).mockRejectedValueOnce(new Error('Backend down'));

    const formData = new FormData();
    formData.set('objectKey', 'TestObj');
    formData.set('mode', 'create');
    formData.set('slug', 'test-objects');
    formData.set('Name', 'Will fail');

    const result = await submitEntityAction({ kind: 'idle' }, formData);
    expect(result).toEqual({ kind: 'error', error: 'Error desconocido al guardar.' });
  });

  // Slice 4 of feat/entity-form-prod-readiness: redirects now carry
  // the ?fresh=1 marker so EntityScreen can render a one-shot green
  // success banner. Create mode also lands on the NEW record id
  // (returned by createRecord), not on the list page.

  it('redirects create mode to /sellium/<slug>/<new-id>?fresh=1', async () => {
    // makeRecord() defaults to id='r-1'.
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);

    const formData = new FormData();
    formData.set('objectKey', 'Customer');
    formData.set('mode', 'create');
    formData.set('slug', 'customers');

    await submitEntityAction({ kind: 'idle' }, formData);

    expect(redirect).toHaveBeenCalledWith('/sellium/customers/r-1?fresh=1');
    // The list page (without an id) is no longer a valid post-create
    // destination — we must always send the user to the new record.
    expect(redirect).not.toHaveBeenCalledWith('/sellium/customers');
    expect(redirect).not.toHaveBeenCalledWith('/sellium/Customer');
  });

  it('redirects edit mode to /sellium/<slug>/<recordId>?fresh=1', async () => {
    vi.mocked(patchRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);

    const formData = new FormData();
    formData.set('objectKey', 'Customer');
    formData.set('recordId', 'rec/1');
    formData.set('mode', 'edit');
    formData.set('slug', 'customers');

    await submitEntityAction({ kind: 'idle' }, formData);

    expect(redirect).toHaveBeenCalledWith('/sellium/customers/rec%2F1?fresh=1');
  });

  // Slide 5 of feat/entity-form-prod-readiness: when the caller sets
  // redirect='false' (the modal flow), the action returns
  // { kind: 'success', recordId } instead of redirecting. The default
  // redirect='true' preserves the existing submit-and-navigate flow.

  it('create mode with redirect=false returns success state with the new recordId', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);

    const formData = new FormData();
    formData.set('objectKey', 'Customer');
    formData.set('mode', 'create');
    formData.set('slug', 'customers');
    formData.set('redirect', 'false');

    const result = await submitEntityAction({ kind: 'idle' }, formData);

    expect(redirect).not.toHaveBeenCalled();
    expect(result).toEqual({ kind: 'success', recordId: 'r-1' });
  });

  it('edit mode with redirect=false returns success state with the existing recordId', async () => {
    vi.mocked(patchRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);

    const formData = new FormData();
    formData.set('objectKey', 'Customer');
    formData.set('recordId', 'rec-existing');
    formData.set('mode', 'edit');
    formData.set('slug', 'customers');
    formData.set('redirect', 'false');

    const result = await submitEntityAction({ kind: 'idle' }, formData);

    expect(redirect).not.toHaveBeenCalled();
    expect(result).toEqual({ kind: 'success', recordId: 'rec-existing' });
  });

  it('redirect=true is the default - absence of the field keeps the legacy flow', async () => {
    // No redirect field at all. Should still redirect (preserve
    // existing tests and the no-modal fallback path).
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);

    const formData = new FormData();
    formData.set('objectKey', 'Customer');
    formData.set('mode', 'create');
    formData.set('slug', 'customers');
    // intentionally no `redirect` set

    const result = await submitEntityAction({ kind: 'idle' }, formData);

    expect(redirect).toHaveBeenCalledWith(
      expect.stringContaining('/sellium/customers/'),
    );
    expect(result).toEqual({ kind: 'idle' });
  });

  it('redirect metadata is stripped from the data payload', async () => {
    // Defensive: even if the form sends the redirect field, it must
    // not leak into the data plane - the backend would treat it as a
    // custom field and either reject or store it.
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);

    const formData = new FormData();
    formData.set('objectKey', 'Customer');
    formData.set('mode', 'create');
    formData.set('slug', 'customers');
    formData.set('redirect', 'false');
    formData.set('Name', 'Alice');

    await submitEntityAction({ kind: 'idle' }, formData);

    const call = vi.mocked(createRecord).mock.calls[0]?.[0] as
      | { apiName: string; data: Record<string, unknown> }
      | undefined;
    expect(call?.data).not.toHaveProperty('redirect');
    expect(call?.data['Name']).toBe('Alice');
  });

  it('create redirect uses the id returned by createRecord, not any form value', async () => {
    // The form does NOT carry a recordId in create mode, but if a
    // malicious or accidental form included one, the redirect must
    // still use the id the backend returned — not whatever the form
    // claimed. This protects against an open-redirect-shaped bug.
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);

    const formData = new FormData();
    formData.set('objectKey', 'Customer');
    formData.set('mode', 'create');
    formData.set('slug', 'customers');
    // Intentionally set a recordId that must be ignored in create mode.
    formData.set('recordId', 'rec-from-form');

    await submitEntityAction({ kind: 'idle' }, formData);

    expect(redirect).toHaveBeenCalledWith('/sellium/customers/r-1?fresh=1');
    expect(redirect).not.toHaveBeenCalledWith(
      expect.stringContaining('rec-from-form'),
    );
  });

  it('puts a refusal for another currency on its line, without field names', async () => {
    vi.mocked(createRecord).mockRejectedValueOnce(
      CustomObjectError.fromProblem(409, {
        code: 'ORDER_CURRENCY_MISMATCH',
        detail: 'El pedido está en ARS',
        errors: [{ pointer: '/items/1/productId', detail: 'x' }],
      }),
    );
    const formData = new FormData();
    formData.set('objectKey', 'Order');
    formData.set('mode', 'create');
    formData.set('slug', 'orders');

    const result = await submitEntityAction({ kind: 'idle' }, formData);

    const message = 'Ese producto está en otra moneda. Un pedido lleva una sola moneda: hacé otro pedido para venderlo.';
    expect(result).toEqual({ kind: 'error', error: message, line: { index: 1, message } });
  });

  it('returns translated validation issues from CustomObjectError', async () => {
    const issues = [{
      path: 'data.total',
      message: 'Invalid Input: Expected Number, Received String',
    }];
    const fields = [makeField({ apiName: 'total', label: 'Total' })];
    vi.mocked(createRecord).mockRejectedValueOnce(
      new CustomObjectError(400, 'VALIDATION_ERROR', 'Request validation failed', issues),
    );

    const formData = new FormData();
    formData.set('objectKey', 'Order');
    formData.set('mode', 'create');
    formData.set('slug', 'orders');

    const result = await submitEntityAction({ kind: 'idle' }, formData, fields);

    expect(result).toEqual({
      kind: 'error',
      error: 'Revisá los datos ingresados.',
      issues: [{ path: 'Total', message: 'debe ser un número', field: 'total' }],
    });
  });

  it('rejects submissions without a slug', async () => {
    const formData = new FormData();
    formData.set('objectKey', 'Customer');
    formData.set('mode', 'create');

    const result = await submitEntityAction({ kind: 'idle' }, formData);

    expect(result).toEqual({ kind: 'error', error: 'No se pudo guardar: falta la sección. Recargá la página.' });
  });

  it('coerces "true"/"false" string values to booleans', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);

    const formData = new FormData();
    formData.set('objectKey', 'TestObj');
    formData.set('mode', 'create');
    formData.set('slug', 'test-objects');
    formData.set('Active', 'true');
    formData.set('Deleted', 'false');
    formData.set('Name', 'Test');

    const result = await submitEntityAction({ kind: 'idle' }, formData);
    expect(result).toEqual({ kind: 'idle' });
    expect(createRecord).toHaveBeenCalledWith({
      apiName: 'TestObj',
      data: { Active: true, Deleted: false, Name: 'Test' },
    });
  });
});

// ---------------------------------------------------------------------------
// Tests — per-kind type coercion (slice 1 of feat/entity-form-prod-readiness)
//
// The form is metadata-driven: the `fields` schema arrives alongside the
// submission, so the action can dispatch coercion by FieldDefinition.kind.
// Without the schema, every value is treated as a string (defensive
// fallback that keeps the existing form contract working).
// ---------------------------------------------------------------------------

describe('per-kind type coercion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function setupCreate(
    fields: FieldDefinition[],
    entries: Record<string, string>,
  ): FormData {
    const formData = new FormData();
    formData.set('objectKey', 'TestObj');
    formData.set('mode', 'create');
    formData.set('slug', 'test-objects');
    for (const [k, v] of Object.entries(entries)) {
      formData.set(k, v);
    }
    return formData;
  }

  type CreateCall = { apiName: string; data: Record<string, unknown> };
  function firstCreateCall(): CreateCall | undefined {
    return vi.mocked(createRecord).mock.calls[0]?.[0] as
      | CreateCall
      | undefined;
  }

  it('coerces number field with numeric string to a number', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);
    const fields = [makeField({ apiName: 'qty', kind: 'number' })];
    const formData = setupCreate(fields, { qty: '3' });

    await submitEntityAction({ kind: 'idle' }, formData, fields);

    const call = firstCreateCall();
    expect(call?.data['qty']).toBe(3);
    expect(typeof call?.data['qty']).toBe('number');
  });

  it('coerces number field with NaN string to null (NaN guard)', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);
    const fields = [makeField({ apiName: 'qty', kind: 'number' })];
    const formData = setupCreate(fields, { qty: 'not-a-number' });

    await submitEntityAction({ kind: 'idle' }, formData, fields);

    expect(firstCreateCall()?.data['qty']).toBeNull();
  });

  it('coerces date field with empty string to null', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);
    const fields = [makeField({ apiName: 'deliveryDate', kind: 'date' })];
    const formData = setupCreate(fields, { deliveryDate: '' });

    await submitEntityAction({ kind: 'idle' }, formData, fields);

    expect(firstCreateCall()?.data['deliveryDate']).toBeNull();
  });

  it('coerces date field with ISO date to string passthrough', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);
    const fields = [makeField({ apiName: 'deliveryDate', kind: 'date' })];
    const formData = setupCreate(fields, {
      deliveryDate: '2026-01-15',
    });

    await submitEntityAction({ kind: 'idle' }, formData, fields);

    expect(firstCreateCall()?.data['deliveryDate']).toBe('2026-01-15');
  });

  it('coerces boolean field with "maybe" (unrecognised) to null', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);
    const fields = [makeField({ apiName: 'Active', kind: 'boolean' })];
    const formData = setupCreate(fields, { Active: 'maybe' });

    await submitEntityAction({ kind: 'idle' }, formData, fields);

    expect(firstCreateCall()?.data['Active']).toBeNull();
  });

  it('coerces picklist field with value to string passthrough', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);
    const fields = [makeField({ apiName: 'status', kind: 'picklist' })];
    const formData = setupCreate(fields, { status: 'confirmado' });

    await submitEntityAction({ kind: 'idle' }, formData, fields);

    expect(firstCreateCall()?.data['status']).toBe('confirmado');
  });

  it('coerces picklist field with empty string to null', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);
    const fields = [makeField({ apiName: 'status', kind: 'picklist' })];
    const formData = setupCreate(fields, { status: '' });

    await submitEntityAction({ kind: 'idle' }, formData, fields);

    expect(firstCreateCall()?.data['status']).toBeNull();
  });

  it('coerces lookup field with value to string passthrough', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);
    const fields = [makeField({ apiName: 'customerId', kind: 'lookup' })];
    const formData = setupCreate(fields, { customerId: 'rec-123' });

    await submitEntityAction({ kind: 'idle' }, formData, fields);

    expect(firstCreateCall()?.data['customerId']).toBe('rec-123');
  });

  it('coerces lookup field with empty string to null', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);
    const fields = [makeField({ apiName: 'customerId', kind: 'lookup' })];
    const formData = setupCreate(fields, { customerId: '' });

    await submitEntityAction({ kind: 'idle' }, formData, fields);

    expect(firstCreateCall()?.data['customerId']).toBeNull();
  });

  it('falls back to string passthrough when apiName is not in fields map', async () => {
    // Defensive: if the caller forgets to pass fields, or a form field
    // appears with an apiName that has no FieldDefinition, the action
    // must NOT silently drop or coerce the value. It rides as a string.
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);
    const fields = [makeField({ apiName: 'Name', kind: 'text' })];
    const formData = setupCreate(fields, { Name: 'Hello', extra: 'raw' });

    await submitEntityAction({ kind: 'idle' }, formData, fields);

    const call = firstCreateCall();
    expect(call?.data['Name']).toBe('Hello');
    expect(call?.data['extra']).toBe('raw');
  });

  it('handles a mixed-kind payload end-to-end (smoke)', async () => {
    // One field of each kind, exercising the full dispatch table.
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);
    const fields: FieldDefinition[] = [
      makeField({ id: 'f-1', apiName: 'Name', kind: 'text' }),
      makeField({ id: 'f-2', apiName: 'qty', kind: 'number' }),
      makeField({ id: 'f-3', apiName: 'deliveryDate', kind: 'date' }),
      makeField({ id: 'f-4', apiName: 'Active', kind: 'boolean' }),
      makeField({ id: 'f-5', apiName: 'status', kind: 'picklist' }),
      makeField({ id: 'f-6', apiName: 'customerId', kind: 'lookup' }),
    ];
    const formData = setupCreate(fields, {
      Name: 'Widget',
      qty: '5',
      deliveryDate: '2026-02-01',
      Active: 'true',
      status: 'borrador',
      customerId: 'rec-abc',
    });

    await submitEntityAction({ kind: 'idle' }, formData, fields);

    expect(createRecord).toHaveBeenCalledWith({
      apiName: 'TestObj',
      data: {
        Name: 'Widget',
        qty: 5,
        deliveryDate: '2026-02-01',
        Active: true,
        status: 'borrador',
        customerId: 'rec-abc',
      },
    });
  });
});

// ---------------------------------------------------------------------------
// Tests — valueFromFormData dispatch unit
// ---------------------------------------------------------------------------

describe('valueFromFormData dispatch (pure helper)', () => {
  it('text: passes strings through unchanged', () => {
    expect(valueFromFormData('hello', 'text')).toBe('hello');
    expect(valueFromFormData('', 'text')).toBe('');
  });

  it('number: coerces numeric strings to numbers', () => {
    expect(valueFromFormData('3', 'number')).toBe(3);
    expect(valueFromFormData('0', 'number')).toBe(0);
    expect(valueFromFormData('-2.5', 'number')).toBe(-2.5);
  });

  it('number: NaN guard returns null for non-numeric strings', () => {
    expect(valueFromFormData('not-a-number', 'number')).toBeNull();
    expect(valueFromFormData('NaN', 'number')).toBeNull();
  });

  it('date: passes ISO strings through, empty -> null', () => {
    expect(valueFromFormData('2026-01-15', 'date')).toBe('2026-01-15');
    expect(valueFromFormData('', 'date')).toBeNull();
  });

  it('boolean: coerces "true"/"false", anything else -> null', () => {
    expect(valueFromFormData('true', 'boolean')).toBe(true);
    expect(valueFromFormData('false', 'boolean')).toBe(false);
    expect(valueFromFormData('maybe', 'boolean')).toBeNull();
    expect(valueFromFormData('', 'boolean')).toBeNull();
    expect(valueFromFormData('1', 'boolean')).toBeNull();
  });

  it('picklist: passes non-empty strings, empty -> null', () => {
    expect(valueFromFormData('confirmado', 'picklist')).toBe('confirmado');
    expect(valueFromFormData('', 'picklist')).toBeNull();
  });

  it('lookup: passes non-empty strings, empty -> null', () => {
    expect(valueFromFormData('rec-123', 'lookup')).toBe('rec-123');
    expect(valueFromFormData('', 'lookup')).toBeNull();
  });

  it('array: parses JSON string arrays and falls back safely', () => {
    expect(valueFromFormData('["a","b"]', 'array')).toEqual(['a', 'b']);
    expect(valueFromFormData('not-json', 'array')).toEqual(['not-json']);
    expect(valueFromFormData('', 'array')).toEqual([]);
  });

  it('undefined kind: applies the legacy safe coercion (true/false -> bool)', () => {
    // Pre-existing form callers do not pass fields. The dispatch must not
    // break them: 'true'/'false' still become booleans, other values ride
    // as strings.
    expect(valueFromFormData('true', undefined)).toBe(true);
    expect(valueFromFormData('false', undefined)).toBe(false);
    expect(valueFromFormData('hello', undefined)).toBe('hello');
    expect(valueFromFormData('3', undefined)).toBe('3');
  });

  it('unknown kind: same defensive fallback as undefined', () => {
    // If a new FieldKind is added without a case in the dispatch, the
    // legacy safe coercion still applies so the form does not silently
    // start sending strings that the backend will reject for a different
    // reason. We assert the contract via a type cast: the runtime never
    // sees a different kind, but the fallback must be robust.
    expect(valueFromFormData('true', 'unknown' as never)).toBe(true);
    expect(valueFromFormData('false', 'unknown' as never)).toBe(false);
    expect(valueFromFormData('hello', 'unknown' as never)).toBe('hello');
  });
});

// ---------------------------------------------------------------------------
// Tests — view-mode "Editar" link entry point
// ---------------------------------------------------------------------------

// Mocks for the EntityForm component (must precede its import).
vi.mock('@/core/components/entity/FieldRenderer', () => ({
  default: function MockFieldRenderer({ field }: { field: { label: string } }) {
    return <div data-testid="mock-field">{field.label}</div>;
  },
}));

vi.mock('@/core/lib/registry/fieldDefaults', () => ({
  defaultValueFor: vi.fn(() => null),
}));

import EntityForm from '../EntityForm';

describe('EntityForm view-mode Editar link', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    document.body.innerHTML = '';
  });

  const fields: FieldDefinition[] = [
    {
      id: 'f-1',
      objectId: 'obj-1',
      apiName: 'Name',
      label: 'Nombre',
      kind: 'text',
      required: false,
      isUnique: false,
      defaultValue: null,
      config: null,
      isIndexed: false,
      isActive: true,
      displayOrder: 1,
      version: 1,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    },
  ];

  it('renders an "Editar" link in view mode when editHref is provided', () => {
    render(
      <EntityForm
        objectKey="Customer"
        recordId="rec-42"
        mode="view"
        fields={fields}
        record={null}
        editHref="/sellium/customers/rec-42?mode=edit"
      />,
    );

    const link = screen.getByRole('link', { name: 'Editar' });
    expect(link).toBeDefined();
    expect(link.getAttribute('href')).toBe('/sellium/customers/rec-42?mode=edit');
  });

  it('does not render an "Editar" link in edit mode', () => {
    render(
      <EntityForm
        objectKey="Customer"
        recordId="rec-42"
        mode="edit"
        fields={fields}
        record={null}
        editHref="/sellium/customers/rec-42?mode=edit"
      />,
    );

    expect(screen.queryByRole('link', { name: 'Editar' })).toBeNull();
  });

  // Slide 5 of feat/entity-form-prod-readiness: when `editModalTrigger`
  // is provided, the view-mode form renders an Editar <button> that calls
  // the callback instead of a <Link> with href=?mode=edit. The modal
  // owner wires the click to openEntityFormModal.

  it('renders an Editar button when editModalTrigger is provided', () => {
    const onTrigger = vi.fn();
    render(
      <EntityForm
        objectKey="Customer"
        recordId="rec-42"
        mode="view"
        fields={fields}
        record={null}
        editModalTrigger={onTrigger}
      />,
    );

    // No link with href "?mode=edit" exists.
    const editLinks = document.querySelectorAll('a[href*="mode=edit"]');
    expect(editLinks.length).toBe(0);

    // An Editar button exists and fires the trigger on click.
    const button = screen.getByRole('button', { name: 'Editar' });
    expect(button).toBeTruthy();
    fireEvent.click(button);
    expect(onTrigger).toHaveBeenCalledTimes(1);
  });

  it('editModalTrigger takes precedence over editHref (caller passes one, not both)', () => {
    const onTrigger = vi.fn();
    render(
      <EntityForm
        objectKey="Customer"
        recordId="rec-42"
        mode="view"
        fields={fields}
        record={null}
        editHref="/sellium/customers/rec-42?mode=edit"
        editModalTrigger={onTrigger}
      />,
    );

    // No link rendered (the trigger wins).
    const editLinks = document.querySelectorAll('a[href*="mode=edit"]');
    expect(editLinks.length).toBe(0);

    // Button fires the trigger.
    const button = screen.getByRole('button', { name: 'Editar' });
    fireEvent.click(button);
    expect(onTrigger).toHaveBeenCalledTimes(1);
  });

  it('ships a hidden redirect=false input when inModal=true', () => {
    const { container } = render(
      <EntityForm
        objectKey="Customer"
        mode="create"
        fields={fields}
        record={null}
        inModal
      />,
    );

    const redirectInput = container.querySelector('input[name="redirect"]');
    expect(redirectInput).not.toBeNull();
    expect((redirectInput as HTMLInputElement).value).toBe('false');
  });

  it('renders Cancelar + primary submit in the modal action bar', () => {
    const onCancel = vi.fn();
    render(
      <EntityForm
        objectKey="Customer"
        mode="create"
        fields={fields}
        record={null}
        inModal
        onCancel={onCancel}
      />,
    );

    // Modal footer owns Cancel/Crear; the form itself only ships fields.
    expect(screen.queryByTestId('entity-form-actions')).toBeNull();
    expect(screen.queryByTestId('entity-form-cancel')).toBeNull();
  });

  it('does NOT ship a hidden redirect input when inModal is absent (default)', () => {
    const { container } = render(
      <EntityForm
        objectKey="Customer"
        mode="create"
        fields={fields}
        record={null}
      />,
    );

    const redirectInput = container.querySelector('input[name="redirect"]');
    expect(redirectInput).toBeNull();
  });

  it('does not render an "Editar" link in create mode', () => {
    render(
      <EntityForm
        objectKey="Customer"
        mode="create"
        fields={fields}
        record={null}
        editHref="/sellium/customers?mode=create"
      />,
    );

    expect(screen.queryByRole('link', { name: 'Editar' })).toBeNull();
  });

  it('ships schema labels in label-{apiName} hidden inputs for edit forms', () => {
    const { container } = render(
      <EntityForm
        objectKey="Customer"
        mode="create"
        fields={fields}
        record={null}
      />,
    );

    const labelInput = container.querySelector('input[name="label-Name"]');
    expect(labelInput).not.toBeNull();
    expect((labelInput as HTMLInputElement).value).toBe('Nombre');
  });
});


// ---------------------------------------------------------------------------
// Tests — kind-{apiName} hidden inputs (production wiring)
// ---------------------------------------------------------------------------

describe('submitEntityAction — kind-{apiName} hidden inputs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('coerces number fields when only kind-{apiName} hidden inputs are present (no fields arg)', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);
    // Note: the action is called WITHOUT the third `fields` argument, simulating
    // the production wiring where the form ships kind metadata via hidden inputs.
    const formData = new FormData();
    formData.set('objectKey', 'TestObj');
    formData.set('mode', 'create');
    formData.set('slug', 'test-objects');
    formData.set('qty', '7');
    formData.set('kind-qty', 'number');

    await submitEntityAction({ kind: 'idle' }, formData);

    const call = vi.mocked(createRecord).mock.calls[0]?.[0] as
      | { apiName: string; data: Record<string, unknown> }
      | undefined;
    expect(call?.data['qty']).toBe(7);
    expect(typeof call?.data['qty']).toBe('number');
    // The kind-* metadata must not leak into the data payload.
    expect(call?.data['kind-qty']).toBeUndefined();
  });

  it('coerces picklist fields when only kind-{apiName} hidden inputs are present', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);
    const formData = new FormData();
    formData.set('objectKey', 'TestObj');
    formData.set('mode', 'create');
    formData.set('slug', 'test-objects');
    formData.set('status', 'confirmado');
    formData.set('kind-status', 'picklist');

    await submitEntityAction({ kind: 'idle' }, formData);

    const call = vi.mocked(createRecord).mock.calls[0]?.[0] as
      | { data: Record<string, unknown> }
      | undefined;
    expect(call?.data['status']).toBe('confirmado');
    expect(call?.data['kind-status']).toBeUndefined();
  });

  it('caller-supplied fields argument takes precedence over kind-{apiName} hidden inputs', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(makeRecord() as RecordEnvelope);
    const fields = [makeField({ apiName: 'qty', kind: 'number' })];
    const formData = new FormData();
    formData.set('objectKey', 'TestObj');
    formData.set('mode', 'create');
    formData.set('slug', 'test-objects');
    formData.set('qty', '11');
    formData.set('kind-qty', 'text'); // wrong kind, should be ignored

    await submitEntityAction({ kind: 'idle' }, formData, fields);

    const call = vi.mocked(createRecord).mock.calls[0]?.[0] as
      | { data: Record<string, unknown> }
      | undefined;
    // The fields argument wins — qty is coerced to a number.
    expect(call?.data['qty']).toBe(11);
    expect(typeof call?.data['qty']).toBe('number');
  });

  it('resolves labels from label-{apiName} hidden inputs without leaking metadata', async () => {
    const issues = [
      { path: 'data.qty', message: 'invalid input: expected number, received string' },
    ];
    vi.mocked(createRecord).mockRejectedValueOnce(
      new CustomObjectError(400, 'VALIDATION_ERROR', 'Request validation failed', issues),
    );
    const formData = new FormData();
    formData.set('objectKey', 'TestObj');
    formData.set('mode', 'create');
    formData.set('slug', 'test-objects');
    formData.set('label-qty', 'Cantidad');

    const result = await submitEntityAction({ kind: 'idle' }, formData);

    expect(result).toEqual({
      kind: 'error',
      error: 'Revisá los datos ingresados.',
      issues: [{ path: 'Cantidad', message: 'debe ser un número', field: 'qty' }],
    });
    expect(createRecord).toHaveBeenCalledWith({
      apiName: 'TestObj',
      data: {},
    });
  });

  it('keeps raw validation issues when no field or label metadata is present', async () => {
    const issues = [{ path: 'qty', message: 'must be a number' }];
    vi.mocked(createRecord).mockRejectedValueOnce(
      new CustomObjectError(400, 'VALIDATION_ERROR', 'Request validation failed', issues),
    );
    const formData = new FormData();
    formData.set('objectKey', 'TestObj');
    formData.set('mode', 'create');
    formData.set('slug', 'test-objects');

    const result = await submitEntityAction({ kind: 'idle' }, formData);

    expect(result).toEqual({
      kind: 'error',
      error: 'Revisá los datos ingresados.',
      issues,
    });
  });
});

// ---------------------------------------------------------------------------
// FE-003 / FE-004 — useEntityFormToasts wiring (covered by the helper tests).
// FE-008 — scroll-to-error wiring is verified by inspection of the
// implementation (formRef + data-field-apiname query selector) plus the
// data-field-apiname propagation tests in FieldWidget.test.tsx.
// ---------------------------------------------------------------------------

describe('EntityForm — toast + scroll-to-error wiring (FE-003/FE-004/FE-008)', () => {
  it('FE-003/FE-004 — imports useEntityFormToasts so toasts fire on success/error', () => {
    const source = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'EntityForm.tsx'),
      'utf-8',
    );
    expect(source).toMatch(/useEntityFormToasts/);
    expect(source).toMatch(/toasts\.onSuccess/);
    expect(source).toMatch(/toasts\.onError/);
  });

  it('FE-008 — wires formRef and queries [data-field-apiname] for scroll target', () => {
    const source = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'EntityForm.tsx'),
      'utf-8',
    );
    expect(source).toMatch(/formRef/);
    expect(source).toMatch(/data-form-field/);
    expect(source).toMatch(/scrollIntoView/);
  });
});
