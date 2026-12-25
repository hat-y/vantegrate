// @vitest-environment jsdom
/**
 * What a field is comes from the schema answer, not from a list in the screen: its label and hint,
 * and when a person does not type it (S27).
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { EntityFormInner } from '../EntityForm';
import EntityDetailContent from '../EntityDetailContent';
import { recordKeys } from '../recordKeys';
import { ToastProvider } from '@/core/components/ui/Toast';
import { PermissionProvider } from '../PermissionProvider';
import { recordLayoutFor } from '@/core/lib/registry/recordLayouts';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

const field = (apiName: string, label: string, extra: Partial<FieldDefinition> = {}) =>
  ({
    id: apiName,
    apiName,
    label,
    kind: 'text',
    required: false,
    displayOrder: 1,
    config: {},
    ...extra,
  }) as unknown as FieldDefinition;

const FIELDS = [
  field('familyId', 'Familia', { help: 'Ayuda del servidor.' }),
  field('reserved', 'Reservado', { systemFilled: 'afterCreate' }),
  field('photos', 'Fotos', { systemFilled: 'files' }),
  field('state', 'Situación', { systemFilled: 'always' }),
  // The same names as standard fields, but the tenant's own: the schema says nothing of them.
  field('stock', 'Depósito'),
  field('imageKeys', 'Claves'),
];
const DATA = { familyId: 'a', reserved: 'b', photos: 'c', state: 'd', stock: 'e', imageKeys: 'f' };
const RECORD = { id: 'p1', data: DATA } as unknown as RecordEnvelope;

function withGrants(ui: React.ReactElement) {
  const grants = ['products:read', 'products:edit', 'products:create'].concat(
    FIELDS.map((f) => `products.${f.apiName}:edit`),
  );
  return render(
    <PermissionProvider
      value={{
        apiName: 'Product',
        canRead: true,
        canCreate: true,
        canEdit: true,
        canDelete: false,
        profile: 'admin',
        grants,
      }}
    >
      <ToastProvider>{ui}</ToastProvider>
    </PermissionProvider>,
  );
}

const form = (mode: 'edit' | 'create') =>
  withGrants(
    <EntityFormInner
      objectKey="Product"
      slug="products"
      mode={mode}
      recordId={mode === 'edit' ? 'p1' : undefined}
      record={mode === 'edit' ? RECORD : null}
      fields={FIELDS}
    />,
  );

const sent = (name: string) => document.querySelector(`input[type="hidden"][name="${name}"]`);

afterEach(cleanup);

describe('the description of a field', () => {
  it('gives the edit form its label, hint and what is not typed', () => {
    form('edit');
    expect(screen.getByLabelText('Familia')).toBeTruthy();
    expect(screen.getByText('Ayuda del servidor.')).toBeTruthy();
    expect(sent('reserved')).toBeNull();
    expect(sent('photos')).toBeNull();
    expect(screen.queryByText('Fotos')).toBeNull();
    // A value the system moves is in no window (S26): the server refuses to have it written.
    expect(sent('state')).toBeNull();
    for (const typed of ['stock', 'imageKeys']) expect(sent(typed)).not.toBeNull();
    expect(screen.getByLabelText('Depósito')).toBeTruthy();
  });

  it('lets a new record type what is typed once', () => {
    form('create');
    expect(sent('reserved')).not.toBeNull();
    expect(sent('photos')).toBeNull();
  });

  it('gives the details the same', () => {
    withGrants(
      <EntityDetailContent
        record={RECORD}
        fields={FIELDS}
        recordId="p1"
        objectKey="Product"
        recordData={DATA}
        onFieldSaved={() => {}}
        canEdit
      />,
    );
    const editable = (name: string) =>
      screen.getByTestId(`inline-detail-${name}-trigger`).getAttribute('role') === 'button';
    expect(screen.getByText('Ayuda del servidor.')).toBeTruthy();
    expect(editable('reserved')).toBe(false);
    expect(editable('stock')).toBe(true);
    expect(screen.queryByTestId('inline-detail-photos-trigger')).toBeNull();
    expect(screen.getByTestId('inline-detail-imageKeys-trigger')).toBeTruthy();
  });

  it('gives the header its labels, but for the one the header words differently', () => {
    const labels = recordKeys({
      layout: { ...recordLayoutFor('Customer'), keys: [
        { source: 'field', apiName: 'email' },
        { source: 'field', apiName: 'phone' },
      ] },
      fields: [field('email', 'Email'), field('phone', 'Celular')],
      canRead: () => true,
      record: RECORD,
      data: {},
    }).map((k) => k.label);
    expect(labels).toEqual(['Correo', 'Celular']);
  });
});
