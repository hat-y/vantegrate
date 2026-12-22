// @vitest-environment jsdom

import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import type { ObjectDefinition } from "@/core/types/customObjects";
import { renderWithQuery as render } from '@/core/lib/query/testUtils';

// All admin server actions are mocked at the module boundary so the client
// panel can be tested without running real server actions.
const createFieldAction = vi.fn();
const disableFieldAction = vi.fn();
const restoreFieldAction = vi.fn();
const disableObjectAction = vi.fn();
const restoreObjectAction = vi.fn();

vi.mock('../actions', () => ({
  createFieldAction: (...args: unknown[]) => createFieldAction(...args),
  listAdminFieldsAction: (...args: unknown[]) => listAdminFieldsAction(...args),
  disableFieldAction: (...args: unknown[]) => disableFieldAction(...args),
  restoreFieldAction: (...args: unknown[]) => restoreFieldAction(...args),
  disableObjectAction: (...args: unknown[]) => disableObjectAction(...args),
  restoreObjectAction: (...args: unknown[]) => restoreObjectAction(...args),
}));

// Field loading is a server action; the server-only admin client must not be
// imported into the client panel bundle.
const listAdminFieldsAction = vi.fn();

// Shared infrastructure: in-app ConfirmDialog + Toast. Mocked so the panel
// exercises its new UX surface without needing a real portal / provider.
const showConfirm = vi.fn(async () => true);

vi.mock('@/core/components/ui/ConfirmDialog', () => ({
  useConfirm: () => ({ showConfirm, dialog: null }),
}));

const toast = vi.fn();

vi.mock('@/core/components/ui/Toast', () => ({
  useToast: () => ({ toast }),
}));

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
}));

const { default: AdminCustomObjectsPanel } = await import('../AdminCustomObjectsPanel');

function makeObject(overrides: Partial<ObjectDefinition> = {}): ObjectDefinition {
  return {
    id: 'obj-1',
    apiName: 'Customer',
    isSystem: false,
    label: 'Cliente',
    pluralLabel: 'Clientes',
    description: undefined,
    isActive: true,
    version: 1,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    permissionResource: "customer",
    owd: "private",
    ...overrides,
  };
}

function makeField(overrides: Record<string, unknown> = {}) {
  return {
    id: 'f-1',
    objectId: 'obj-1',
    apiName: 'websiteUrl',
    label: 'Sitio web',
    kind: 'link',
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

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  showConfirm.mockResolvedValue(true);
});

describe('AdminCustomObjectsPanel', () => {
  it('renders the object picker with a default selection', async () => {
    listAdminFieldsAction.mockResolvedValue({ ok: true, value: [] });
    const objects = [makeObject(), makeObject({ apiName: 'Product', label: 'Producto' })];
    render(<AdminCustomObjectsPanel objects={objects} />);
    await waitFor(() => {
      const selects = screen.getAllByRole('combobox');
      expect(selects[0]).toBeDefined();
    });
    const selects = screen.getAllByRole('combobox');
    expect((selects[0] as HTMLSelectElement).value).toBe('Customer');
    expect(listAdminFieldsAction).toHaveBeenCalledWith({ apiName: 'Customer' });
  });

  it('shows field-loading errors returned by the server action', async () => {
    listAdminFieldsAction.mockResolvedValue({
      ok: false,
      error: 'El backend no está disponible.',
    });

    render(<AdminCustomObjectsPanel objects={[makeObject()]} />);

    await waitFor(() => {
      expect(screen.getByText('No se pudieron cargar los campos: El backend no está disponible.')).toBeDefined();
    });
  });

  it('exposes image and link as selectable kind options (NOT auto-added)', async () => {
    listAdminFieldsAction.mockResolvedValue({ ok: true, value: [] });
    render(<AdminCustomObjectsPanel objects={[makeObject()]} />);

    await waitFor(() => {
      expect(screen.getAllByRole('combobox').length).toBeGreaterThanOrEqual(2);
    });

    const kindSelect = findKindSelect();
    expect(kindSelect).toBeDefined();
    const options = Array.from((kindSelect as HTMLSelectElement).options).map((o) => o.value);
    expect(options).toContain('image');
    expect(options).toContain('link');
    expect(options).toContain('text');
    expect(options).toContain('number');
  });

  it('passes image kind through to createFieldAction', async () => {
    listAdminFieldsAction.mockResolvedValue({ ok: true, value: [] });
    createFieldAction.mockResolvedValueOnce({ ok: true, value: makeField({ kind: 'image' }) });

    render(<AdminCustomObjectsPanel objects={[makeObject()]} />);

    await waitFor(() => {
      expect(screen.getAllByRole('combobox').length).toBeGreaterThanOrEqual(2);
    });

    const kindSelect = findKindSelect() as HTMLSelectElement;
    fireEvent.change(kindSelect, { target: { value: 'image' } });

    fireEvent.change(screen.getByPlaceholderText('ej. websiteUrl'), {
      target: { value: 'photoUrl' },
    });
    fireEvent.change(screen.getByPlaceholderText('ej. Sitio web'), {
      target: { value: 'Imagen' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Crear campo/ }));

    await waitFor(() => {
      expect(createFieldAction).toHaveBeenCalledWith({
        apiName: 'Customer',
        field: { apiName: 'photoUrl', label: 'Imagen', kind: 'image' },
      });
    });
  });

  it('disables a field when the per-field Desactivar button is clicked', async () => {
    listAdminFieldsAction.mockResolvedValue({ ok: true, value: [makeField({ id: 'f-1' })] });
    disableFieldAction.mockResolvedValueOnce({ ok: true, value: undefined });

    render(<AdminCustomObjectsPanel objects={[makeObject()]} />);

    await waitFor(() => {
      expect(screen.getByText('Sitio web')).toBeDefined();
    });

    fireEvent.click(findButtonByExactText('Desactivar'));

    await waitFor(() => {
      expect(disableFieldAction).toHaveBeenCalledWith({
        apiName: 'Customer',
        fieldId: 'f-1',
      });
    });
  });

  it('restores an inactive field when the per-field Restaurar button is clicked', async () => {
    listAdminFieldsAction.mockResolvedValue({
      ok: true,
      value: [
        makeField({ id: 'f-3', apiName: 'oldField', isActive: false, label: 'Old Field' }),
      ],
    });
    restoreFieldAction.mockResolvedValueOnce({ ok: true, value: undefined });

    render(<AdminCustomObjectsPanel objects={[makeObject()]} />);

    await waitFor(() => {
      expect(screen.getByText('Old Field')).toBeDefined();
    });

    fireEvent.click(findButtonByExactText('Restaurar'));

    await waitFor(() => {
      expect(restoreFieldAction).toHaveBeenCalledWith({
        apiName: 'Customer',
        fieldId: 'f-3',
      });
    });
  });

  // -------------------------------------------------------------------------
  // UX-gap coverage: in-app confirmation, toast feedback, field creation
  // errors, and aria-busy on the admin actions.
  // -------------------------------------------------------------------------

  it('replaces window.confirm with the in-app ConfirmDialog when disabling an object', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    listAdminFieldsAction.mockResolvedValue({ ok: true, value: [] });
    disableObjectAction.mockResolvedValueOnce({ ok: true, value: undefined });

    render(<AdminCustomObjectsPanel objects={[makeObject()]} />);
    fireEvent.click(findButtonByExactText('Desactivar objeto'));

    await waitFor(() => {
      expect(showConfirm).toHaveBeenCalledTimes(1);
    });
    expect(confirmSpy).not.toHaveBeenCalled();
    const call = (showConfirm.mock.calls[0] as unknown[] | undefined)?.[0] as Record<string, unknown> | undefined;
    expect(call).toBeDefined();
    expect(call!.destructive).toBe(true);
    expect(typeof call!.title).toBe('string');
  });

  it('does not disable the object when the ConfirmDialog is declined', async () => {
    showConfirm.mockResolvedValueOnce(false);
    listAdminFieldsAction.mockResolvedValue({ ok: true, value: [] });

    render(<AdminCustomObjectsPanel objects={[makeObject()]} />);
    fireEvent.click(findButtonByExactText('Desactivar objeto'));

    await waitFor(() => {
      expect(showConfirm).toHaveBeenCalledTimes(1);
    });
    expect(disableObjectAction).not.toHaveBeenCalled();
  });

  it('emits a success toast after a successful object disable', async () => {
    listAdminFieldsAction.mockResolvedValue({ ok: true, value: [] });
    disableObjectAction.mockResolvedValueOnce({ ok: true, value: undefined });

    render(<AdminCustomObjectsPanel objects={[makeObject()]} />);
    fireEvent.click(findButtonByExactText('Desactivar objeto'));

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'success' }),
      );
    });
  });

  it('emits an error toast when an object action returns ok=false', async () => {
    listAdminFieldsAction.mockResolvedValue({ ok: true, value: [] });
    disableObjectAction.mockResolvedValueOnce({
      ok: false,
      error: 'No se puede desactivar un objeto del sistema.',
    });

    render(<AdminCustomObjectsPanel objects={[makeObject()]} />);
    fireEvent.click(findButtonByExactText('Desactivar objeto'));

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'error',
          description: 'No se puede desactivar un objeto del sistema.',
        }),
      );
    });
  });

  it('surfaces field-creation errors as an inline error AND a toast (was previously swallowed)', async () => {
    listAdminFieldsAction.mockResolvedValue({ ok: true, value: [] });
    createFieldAction.mockResolvedValueOnce({
      ok: false,
      error: 'Ya existe un campo con ese apiName.',
    });

    render(<AdminCustomObjectsPanel objects={[makeObject()]} />);

    await waitFor(() => {
      expect(screen.getAllByRole('combobox').length).toBeGreaterThanOrEqual(2);
    });

    fireEvent.change(screen.getByPlaceholderText('ej. websiteUrl'), {
      target: { value: 'duplicateName' },
    });
    fireEvent.change(screen.getByPlaceholderText('ej. Sitio web'), {
      target: { value: 'Duplicado' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Crear campo/ }));

    // The form must keep the user's input so they can edit it instead of
    // restarting, AND the backend message must reach them through both
    // surfaces (the inline alert + a toast).
    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'error',
          description: 'Ya existe un campo con ese apiName.',
        }),
      );
    });
    expect(
      screen.getAllByText('Ya existe un campo con ese apiName.').length,
    ).toBeGreaterThanOrEqual(1);
    expect((screen.getByPlaceholderText('ej. websiteUrl') as HTMLInputElement).value).toBe(
      'duplicateName',
    );
    expect((screen.getByPlaceholderText('ej. Sitio web') as HTMLInputElement).value).toBe(
      'Duplicado',
    );
  });

  it('emits a success toast after a successful field creation', async () => {
    listAdminFieldsAction.mockResolvedValue({ ok: true, value: [] });
    createFieldAction.mockResolvedValueOnce({ ok: true, value: makeField() });

    render(<AdminCustomObjectsPanel objects={[makeObject()]} />);

    await waitFor(() => {
      expect(screen.getAllByRole('combobox').length).toBeGreaterThanOrEqual(2);
    });

    fireEvent.change(screen.getByPlaceholderText('ej. websiteUrl'), {
      target: { value: 'newField' },
    });
    fireEvent.change(screen.getByPlaceholderText('ej. Sitio web'), {
      target: { value: 'Nuevo campo' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Crear campo/ }));

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'success' }),
      );
    });
  });

  it('shows the new field in the table after a successful creation (list refetched)', async () => {
    listAdminFieldsAction
      .mockResolvedValueOnce({ ok: true, value: [] })
      .mockResolvedValue({
        ok: true,
        value: [makeField({ apiName: 'newField', label: 'Campo recien creado' })],
      });
    createFieldAction.mockResolvedValueOnce({ ok: true, value: makeField() });

    render(<AdminCustomObjectsPanel objects={[makeObject()]} />);

    await waitFor(() => {
      expect(screen.getAllByRole('combobox').length).toBeGreaterThanOrEqual(2);
    });
    expect(screen.queryByText('Campo recien creado')).toBeNull();

    fireEvent.change(screen.getByPlaceholderText('ej. websiteUrl'), {
      target: { value: 'newField' },
    });
    fireEvent.change(screen.getByPlaceholderText('ej. Sitio web'), {
      target: { value: 'Campo recien creado' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Crear campo/ }));

    expect(await screen.findByText('Campo recien creado', { selector: 'td, span, div' })).toBeTruthy();
    expect(listAdminFieldsAction).toHaveBeenCalledTimes(2);
  });

  it('marks the disable-object button aria-busy while pending', async () => {
    listAdminFieldsAction.mockResolvedValue({ ok: true, value: [] });
    let resolveDisable: ((value: { ok: boolean; value: unknown }) => void) | undefined;
    disableObjectAction.mockImplementationOnce(
      () =>
        new Promise<{ ok: boolean; value: unknown }>((resolve) => {
          resolveDisable = resolve;
        }),
    );

    render(<AdminCustomObjectsPanel objects={[makeObject()]} />);
    const button = findButtonByExactText('Desactivar objeto');
    fireEvent.click(button);

    await waitFor(() => {
      expect(button.getAttribute('aria-busy')).toBe('true');
    });

    resolveDisable?.({ ok: true, value: undefined });
    await waitFor(() => {
      expect(button.getAttribute('aria-busy')).toBe('false');
    });
  });

  it('marks the create-field submit button aria-busy while pending', async () => {
    listAdminFieldsAction.mockResolvedValue({ ok: true, value: [] });
    let resolveCreate: ((value: { ok: boolean; value: unknown }) => void) | undefined;
    createFieldAction.mockImplementationOnce(
      () =>
        new Promise<{ ok: boolean; value: unknown }>((resolve) => {
          resolveCreate = resolve;
        }),
    );

    render(<AdminCustomObjectsPanel objects={[makeObject()]} />);

    await waitFor(() => {
      expect(screen.getAllByRole('combobox').length).toBeGreaterThanOrEqual(2);
    });

    fireEvent.change(screen.getByPlaceholderText('ej. websiteUrl'), {
      target: { value: 'pendingField' },
    });
    fireEvent.change(screen.getByPlaceholderText('ej. Sitio web'), {
      target: { value: 'Pendiente' },
    });

    const submitButton = screen.getByRole('button', { name: /Creando|Crear campo/ });
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(submitButton.getAttribute('aria-busy')).toBe('true');
    });

    resolveCreate?.({ ok: true, value: makeField() });
    await waitFor(() => {
      expect(submitButton.getAttribute('aria-busy')).toBe('false');
    });
  });

  it('says so when an action cannot reach the server', async () => {
    listAdminFieldsAction.mockResolvedValue({ ok: true, value: [makeField()] });
    disableFieldAction.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<AdminCustomObjectsPanel objects={[makeObject()]} />);
    await screen.findByText('Sitio web');
    fireEvent.click(findButtonByExactText('Desactivar'));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'error', description: 'No se pudo completar la acción. Intentá de nuevo.' }),
      ),
    );
  });
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Find the create-field kind <select> (the one that has Imagen as an option). */
function findKindSelect(): HTMLSelectElement | undefined {
  return screen.getAllByRole('combobox').find((el) =>
    Array.from((el as HTMLSelectElement).options).some(
      (o) => o.text === 'Imagen (URL http/https)',
    ),
  ) as HTMLSelectElement | undefined;
}

/**
 * Find a button whose visible text equals `text` exactly. Avoids the
 * substring match default in getByRole, which would happily match e.g.
 * "Desactivar" against "Desactivar objeto".
 */
function findButtonByExactText(text: string): HTMLButtonElement {
  const match = screen.getAllByRole('button').find((b) => b.textContent?.trim() === text);
  if (!match) {
    const available = screen
      .getAllByRole('button')
      .map((b) => `"${b.textContent?.trim()}"`)
      .join(', ');
    throw new Error(`No button found with exact text "${text}". Available: ${available}`);
  }
  return match as HTMLButtonElement;
}