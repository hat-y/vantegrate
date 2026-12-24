// @vitest-environment jsdom
// sellium-records S12-S13: the notice of a repeated customer and the messages of a refused write.
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import EntityDetailView from '@/core/components/entity/EntityDetailView';
import EntityFormModal from '@/core/components/entity/EntityFormModal';
import { PermissionProvider } from '@/core/components/entity/PermissionProvider';
import { ToastProvider } from '@/core/components/ui/Toast';
import { submitEntityAction } from '@/core/components/entity/EntityForm.actions';
import { inlinePatchRecordAction } from '@/core/components/entity/InlineEdit.actions';
import { restoreEntity } from '@/core/components/entity/RestoreEntityButton.actions';
import { CustomObjectError, type FieldDefinition, type RecordEnvelope } from '@/core/types/customObjects';
import { customerTwinsAction } from '../actions';

// Next's router is the same object on every render.
const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('../actions', () => ({ customerTwinsAction: vi.fn() }));

const createRecord = vi.fn();
const patchRecord = vi.fn();
const restoreRecord = vi.fn();
vi.mock('@/core/lib/customObjectsClient', () => ({
  createRecord: (...a: unknown[]) => createRecord(...a),
  patchRecord: (...a: unknown[]) => patchRecord(...a),
  restoreRecord: (...a: unknown[]) => restoreRecord(...a),
}));
vi.mock('@/core/lib/permissions/requireCapability', () => ({
  requireCapability: async () => ({ grants: ['products:edit', 'customers:create', 'customers:edit', 'products.sku:edit', 'customers.email:edit', 'customers.Name:edit'] }),
}));

const twins = vi.mocked(customerTwinsAction);
const LUCIA = {
  id: 'c2',
  name: 'Lucía Gómez',
  matches: ['email', 'phone'],
  values: ['lucia@ejemplo.com', '341 555-0000'],
};

beforeEach(() => {
  vi.clearAllMocks();
  twins.mockResolvedValue({ kind: 'ok', items: [] });
});
afterEach(cleanup);

const name = {
  id: 'Name',
  objectId: 'o',
  apiName: 'Name',
  label: 'Nombre',
  kind: 'text',
  required: false,
  isUnique: false,
  defaultValue: null,
  config: null,
  isIndexed: false,
  isActive: true,
  displayOrder: 0,
  version: 1,
  createdAt: '',
  updatedAt: '',
} as FieldDefinition;

const record: RecordEnvelope = {
  id: 'c1',
  objectId: 'o',
  data: { Name: 'Lucía' },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
  createdBy: 'u',
  lastModifiedBy: 'u',
};

function wrap(ui: React.ReactElement, apiName: string) {
  return renderWithQuery(
    <PermissionProvider
      value={{
        apiName,
        canRead: true,
        canCreate: true,
        canEdit: true,
        canDelete: false,
        profile: 'user',
        grants: ['customers:read', 'customers:create', 'customers:edit', 'customers.Name:edit'],
      }}
    >
      <ToastProvider>{ui}</ToastProvider>
    </PermissionProvider>,
  );
}

const page = (objectKey = 'Customer') =>
  wrap(
    <EntityDetailView objectKey={objectKey} slug="customers" recordId="c1" record={record} fields={[name]} />,
    objectKey,
  );

describe('the record of a customer with a twin', () => {
  it('shows a notice with a link to it', async () => {
    twins.mockResolvedValue({
      kind: 'ok',
      items: [LUCIA, { id: 'c3', name: 'Obras SRL', matches: ['identificacion'], values: ['20-1-9'] }],
    });
    page();
    const notice = await screen.findByRole('region', { name: 'Posible duplicado' });
    expect(twins).toHaveBeenCalledWith('c1');
    expect(within(notice).getByRole('link', { name: 'Lucía Gómez' }).getAttribute('href')).toBe('/sellium/customers/c2');
    expect(notice.textContent).toContain(
      'Se parece a Lucía Gómez: mismo correo (lucia@ejemplo.com) y teléfono (341 555-0000).',
    );
    expect(within(notice).getByRole('link', { name: 'Lucía Gómez' }).className.split(' ')).toContain('underline');
    expect(notice.textContent).toContain('Se parece a Obras SRL: mismo número de identificación (20-1-9).');
  });

  it('shows nothing without one, and never for another object', async () => {
    page();
    await waitFor(() => expect(twins).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: 'Posible duplicado' })).toBeNull();
    cleanup();
    twins.mockClear();
    page('Category');
    expect(twins).not.toHaveBeenCalled();
  });

  it('says it could not check, and tries again', async () => {
    twins.mockResolvedValueOnce({ kind: 'error' }).mockResolvedValueOnce({ kind: 'ok', items: [LUCIA] });
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('link', { name: 'Lucía Gómez' })).toBeTruthy();
  });
});

describe('saving a customer in the form', () => {
  it.each(['create', 'edit'] as const)('gives a notice with a link after %s, and keeps the save', async (mode) => {
    createRecord.mockResolvedValue({ id: 'c1' });
    patchRecord.mockResolvedValue({ id: 'c1' });
    twins.mockResolvedValue({ kind: 'ok', items: [LUCIA] });
    const saved = vi.fn();
    function Opened() {
      const [open, setOpen] = useState(true);
      return (
        <EntityFormModal
          description="Cliente."
          open={open}
          onClose={() => setOpen(false)}
          mode={mode}
          objectKey="Customer"
          slug="customers"
          recordId={mode === 'edit' ? 'c1' : undefined}
          fields={[name]}
          record={mode === 'edit' ? record : null}
          onSuccess={saved}
        />
      );
    }
    wrap(<Opened />, 'Customer');
    // An edit with nothing changed sends nothing.
    fireEvent.change(document.querySelector('form input:not([type="hidden"])') as HTMLInputElement, {
      target: { value: 'Lucía G.' },
    });
    fireEvent.submit(document.querySelector('form') as HTMLFormElement);
    expect(await screen.findByText('Posible duplicado')).toBeTruthy();
    expect(
      screen.getByText('Se parece a Lucía Gómez: mismo correo (lucia@ejemplo.com) y teléfono (341 555-0000).'),
    ).toBeTruthy();
    expect(saved).toHaveBeenCalledWith('c1');
    expect(screen.getByRole('link', { name: 'Abrir Lucía Gómez' }).getAttribute('href')).toBe('/sellium/customers/c2');
  });
});

const TAKEN = 'El SKU «AB_1» ya lo tiene el producto «Taladro».';
const refusal = (code: string, detail: string, pointer: string) =>
  CustomObjectError.fromProblem(code === 'INVALID_EMAIL' ? 400 : 409, {
    code,
    detail,
    errors: [{ pointer, detail }],
  });

function form(objectKey: string, field: string) {
  const data = new FormData();
  for (const [key, value] of Object.entries({ objectKey, slug: 'x', mode: 'edit', recordId: 'r', [field]: 'v' })) {
    data.set(key, value);
  }
  return data;
}

describe('a refused write says why', () => {
  it.each([
    ['DUPLICATE_SKU', TAKEN, '/data/sku', 'Product', 'sku'],
    ['INVALID_EMAIL', 'Escribí un correo válido, como nombre@dominio.com.', '/data/email', 'Customer', 'email'],
  ])('%s in the form, in the inline edit', async (code, detail, pointer, objectKey, field) => {
    patchRecord.mockRejectedValue(refusal(code, detail, pointer));
    expect(await submitEntityAction({ kind: 'idle' }, form(objectKey, field))).toEqual({ kind: 'error', error: detail, field });
    const inline = await inlinePatchRecordAction({ apiName: objectKey, recordId: 'r', fieldApiName: field, value: 'v' });
    expect(inline).toMatchObject({ kind: 'error', message: detail });
  });

  it('when restoring a product whose SKU was taken', async () => {
    restoreRecord.mockRejectedValue(refusal('DUPLICATE_SKU', TAKEN, '/data/sku'));
    expect(await restoreEntity({ apiName: 'Product', recordId: 'r' })).toEqual({ error: TAKEN });
  });
});
