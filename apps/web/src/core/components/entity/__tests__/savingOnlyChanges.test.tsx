// @vitest-environment jsdom
// modal-no-description: the window under test sets its own
/** Saving sends only what the person changed, so two people do not erase each other (S25c). */

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { resetLookupOptionsCache } from '@/core/components/forms/lookupOptions';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/core/lib/customObjectsClient', () => ({
  createRecord: vi.fn(),
  patchRecord: vi.fn(),
  listFields: vi.fn(),
  getRecord: vi.fn(),
  listRecords: vi.fn(),
}));
const GRANTS = vi.hoisted(() => ({ current: [] as string[] }));
vi.mock('@/core/lib/permissions/requireCapability', () => ({
  requireCapability: vi.fn(async () => ({ profile: 'admin', grants: GRANTS.current })),
}));
vi.mock('@/core/components/ui/Toast', () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  useToast: () => ({ toast: vi.fn() }),
}));

import EntityFormModal from '../EntityFormModal';
import { PermissionProvider } from '../PermissionProvider';
import { createRecord, patchRecord } from '@/core/lib/customObjectsClient';

let order = 0;
const field = (apiName: string, label: string, over: Partial<FieldDefinition> = {}) =>
  ({
    id: apiName,
    objectId: 'o',
    apiName,
    label,
    kind: 'text',
    required: false,
    isUnique: false,
    defaultValue: null,
    config: {},
    displayOrder: ++order,
    askOnCreate: true,
    ...over,
  }) as FieldDefinition;

const FIELDS = [
  field('Name', 'Nombre', { required: true }),
  field('email', 'Correo'),
  field('phone', 'Teléfono'),
  field('channel', 'Canal', { kind: 'picklist', config: { options: ['Web', 'Mostrador', 'Correo'] } }),
  field('companyId', 'Empresa', { kind: 'lookup', config: { targetObjectKey: 'Company' } }),
  field('limit', 'Tope', { kind: 'number' }),
  field('vip', 'VIP', { kind: 'boolean' }),
  field('status', 'Situación', { defaultValue: 'activo', required: true }),
  field('tier', 'Nivel', { defaultValue: 'base' }),
];

const onClose = vi.fn();
async function open(mode: 'create' | 'edit', data: Record<string, unknown> | null = null) {
  GRANTS.current = [
    ...['read', 'create', 'edit'].map((a) => `customers:${a}`),
    ...FIELDS.map((f) => `customers.${f.apiName}:edit`),
  ];
  renderWithQuery(
    <PermissionProvider
      value={{ apiName: 'Customer', canRead: true, canCreate: true, canEdit: true, canDelete: false, profile: 'admin', grants: GRANTS.current }}
    >
      <EntityFormModal
        open
        onClose={onClose}
        mode={mode}
        objectKey="Customer"
        slug="customers"
        recordId={data ? 'r1' : undefined}
        fields={FIELDS}
        record={data ? ({ id: 'r1', data } as unknown as RecordEnvelope) : null}
        objectLabels={{ label: 'Cliente' }}
      />
    </PermissionProvider>,
  );
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

const input = (name: RegExp | string) => screen.getByLabelText(name) as HTMLInputElement;
const type = (name: RegExp | string, value: string) => fireEvent.change(input(name), { target: { value } });
const submit = async () => {
  await act(async () => { fireEvent.click(screen.getByTestId('entity-form-submit')); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
const patched = () => vi.mocked(patchRecord).mock.calls.map((call) => call[0].data);
const created = () => vi.mocked(createRecord).mock.calls.map((call) => call[0].data);

const STORED = { Name: 'Ana', email: 'ana@x.test', channel: 'Web', companyId: 'c1', limit: 5, vip: true, status: 'activo' };

beforeEach(() => {
  resetLookupOptionsCache();
  onClose.mockClear();
  vi.mocked(createRecord).mockReset().mockResolvedValue({ id: 'new' } as never);
  vi.mocked(patchRecord).mockReset().mockResolvedValue({ id: 'r1' } as never);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ items: [{ id: 'c1', data: { Name: 'Acme' } }] }), { status: 200 })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('saving an existing record', () => {
  it('sends only the field the person changed', async () => {
    await open('edit', STORED);
    type('Teléfono', '11 5555');
    await submit();
    expect(patched()).toEqual([{ phone: '11 5555' }]);
  });

  it('sends what was cleared on purpose as null, of every kind', async () => {
    await open('edit', STORED);
    type('Correo', '');
    type('Canal', '');
    type('Tope', '');
    type('VIP', '');
    const company = screen.getByRole('combobox', { name: 'Empresa' });
    await act(async () => { company.focus(); });
    fireEvent.change(company, { target: { value: '' } });
    await act(async () => { input('Correo').focus(); });
    await submit();
    expect(patched()).toEqual([{ email: null, channel: null, companyId: null, limit: null, vip: null }]);
  });

  it('sends nothing and closes when nothing changed, or what changed was put back', async () => {
    await open('edit', STORED);
    type('Correo', 'otra@x.test');
    type('Correo', 'ana@x.test');
    type('Teléfono', '1');
    type('Teléfono', '');
    await submit();
    expect(patchRecord).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});

describe('creating a record', () => {
  it('says nothing of an empty text that was never touched', async () => {
    await open('create');
    type(/Nombre/, 'Ana');
    type('Teléfono', '1');
    type('Teléfono', '');
    await submit();
    expect(created()).toEqual([{ Name: 'Ana', status: 'activo', tier: 'base' }]);
  });

  it('sends a default the person cleared as null, never the default again', async () => {
    await open('create');
    type(/Nombre/, 'Ana');
    type('Nivel', '');
    await submit();
    expect(created()).toEqual([{ Name: 'Ana', status: 'activo', tier: null }]);
  });
});
