// @vitest-environment jsdom
// modal-no-description: the window under test sets its own
/** A create whose answer is lost is not known to have failed, so it does not invite to create twice (S25c). */

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import { BackendError } from '@/core/lib/errors/userError';
import { CustomObjectError, type FieldDefinition } from '@/core/types/customObjects';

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
const GRANTS = vi.hoisted(() => ['customers:read', 'customers:create', 'customers:edit', 'customers.Name:edit']);
vi.mock('@/core/lib/permissions/requireCapability', () => ({
  requireCapability: vi.fn(async () => ({ profile: 'admin', grants: GRANTS })),
}));
const toast = vi.fn();
vi.mock('@/core/components/ui/Toast', () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  useToast: () => ({ toast }),
}));
const actions = vi.hoisted(() => ({ broken: false }));
vi.mock('../EntityForm.actions', async (original) => {
  const real = await original<typeof import('../EntityForm.actions')>();
  return {
    submitEntityAction: async (...args: Parameters<typeof real.submitEntityAction>) => {
      // The browser never hears back from the server action.
      if (actions.broken) throw new TypeError('Failed to fetch');
      return real.submitEntityAction(...args);
    },
  };
});

import EntityFormModal from '../EntityFormModal';
import { PermissionProvider } from '../PermissionProvider';
import { createRecord, patchRecord } from '@/core/lib/customObjectsClient';

const NAME = {
  id: 'Name', objectId: 'o', apiName: 'Name', label: 'Nombre', kind: 'text',
  required: true, isUnique: false, defaultValue: null, config: {}, displayOrder: 1,
} as unknown as FieldDefinition;

async function open(mode: 'create' | 'edit' = 'create') {
  renderWithQuery(
    <PermissionProvider
      value={{ apiName: 'Customer', canRead: true, canCreate: true, canEdit: true, canDelete: false, profile: 'admin', grants: GRANTS }}
    >
      <EntityFormModal
        open
        onClose={() => {}}
        mode={mode}
        objectKey="Customer"
        slug="customers"
        recordId={mode === 'edit' ? 'r1' : undefined}
        fields={[NAME]}
        record={mode === 'edit' ? ({ id: 'r1', data: { Name: 'Ana' } } as never) : null}
        objectLabels={{ label: 'Cliente' }}
      />
    </PermissionProvider>,
  );
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}
const name = () => screen.getByLabelText(/Nombre/) as HTMLInputElement;
const primary = () => screen.getByTestId('entity-form-submit') as HTMLButtonElement;
const save = async () => {
  await act(async () => { name().focus(); });
  fireEvent.change(name(), { target: { value: 'Ana B' } });
  await act(async () => {
    primary().focus();
    fireEvent.click(primary());
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
const UNKNOWN = /No se sabe si quedó guardado/;

beforeEach(() => {
  actions.broken = false;
  toast.mockClear();
  vi.mocked(createRecord).mockReset();
  vi.mocked(patchRecord).mockReset();
});
afterEach(cleanup);

describe('the answer of a create is lost', () => {
  it.each([
    ['the backend could not be reached', () => new BackendError(502)],
    ['the server failed', () => new CustomObjectError(500, 'INTERNAL_ERROR', 'x')],
    ['it timed out', () => new CustomObjectError(408, 'REQUEST_TIMEOUT', 'x')],
    ['the browser lost the connection', () => null],
  ])('when %s it says so, keeps what was typed and offers the list', async (_, failure) => {
    const error = failure();
    if (error) vi.mocked(createRecord).mockRejectedValue(error);
    else actions.broken = true;
    await open();
    await save();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(UNKNOWN);
    expect(alert.textContent).not.toMatch(/intentá de nuevo\./i);
    const list = within(alert).getByRole('link', { name: 'Ver la lista' });
    expect([list.getAttribute('href'), list.getAttribute('target')]).toEqual(['/sellium/customers', '_blank']);
    expect(name().value).toBe('Ana B');
    expect(primary().textContent).toBe('Crear de todos modos');
    expect(document.activeElement).toBe(name());
  });

  it('a clear refusal stays as it was, with the focus back in the field', async () => {
    vi.mocked(createRecord).mockRejectedValue(new CustomObjectError(409, 'CONFLICT', 'x'));
    await open();
    await save();
    expect(screen.getByRole('alert').textContent).toBe('Ese elemento ya existe o cambió mientras lo editabas.');
    expect(primary().textContent).toBe('Crear cliente');
    expect(document.activeElement).toBe(name());
  });

  it.each(['create', 'edit'] as const)('a busy company is no lost answer: its sentence, what was typed and the same button (%s)', async (mode) => {
    const busy = 'Estamos guardando otros datos en este momento. Probá de nuevo en unos segundos. No se guardó nada.';
    const failure = new CustomObjectError(503, 'BUSY', busy);
    vi.mocked(createRecord).mockRejectedValue(failure);
    vi.mocked(patchRecord).mockRejectedValue(failure);
    await open(mode);
    await save();
    expect(screen.getByRole('alert').textContent).toBe(busy);
    expect(name().value).toBe('Ana B');
    expect(primary().textContent).toBe(mode === 'create' ? 'Crear cliente' : 'Guardar cambios');
  });

  it('an edit, which can be saved again, only says it could not', async () => {
    actions.broken = true;
    await open('edit');
    await save();
    expect(screen.getByRole('alert').textContent).toBe('No se pudo guardar. Revisá tu conexión e intentá de nuevo.');
    expect(primary().textContent).toBe('Guardar cambios');
    expect(document.activeElement).toBe(name());
  });
});
