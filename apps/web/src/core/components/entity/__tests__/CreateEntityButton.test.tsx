// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// CreateEntityButton.test.tsx — client-side wrapper that owns the create modal.
// ---------------------------------------------------------------------------

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} from '@testing-library/react';
import { withPermissions } from './permissionTestUtils';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('@/core/components/ui/Modal', () => ({
  default: function MockModalShell({
    open,
    title,
    children,
    onClose,
  }: {
    open: boolean;
    onClose: () => void;
    title: string;
    children: React.ReactNode;
  }) {
    if (!open) return null;
    return (
      <div role="dialog" aria-modal="true">
        <h2 data-testid="modal-title">{title}</h2>
        <button type="button" onClick={onClose} data-testid="modal-close">
          Cerrar
        </button>
        {children}
      </div>
    );
  },
}));

vi.mock('@/core/components/entity/EntityFormModal', () => ({
  default: function MockEntityFormModal({
    open,
    mode,
    objectKey,
    slug,
    onClose,
    onSuccess,
  }: {
    open: boolean;
    onClose: () => void;
    onSuccess?: (recordId: string) => void;
    mode: 'create' | 'edit';
    objectKey: string;
    slug: string;
    fields: unknown[];
    record: unknown;
  }) {
    if (!open) return null;
    return (
      <div
        data-testid="entity-form-modal"
        data-mode={mode}
        data-object-key={objectKey}
        data-slug={slug}
      >
        <button type="button" onClick={onClose} data-testid="modal-cancel">
          Cancelar
        </button>
        {onSuccess ? (
          <button
            type="button"
            data-testid="modal-fire-success"
            onClick={() => onSuccess('rec-test-1')}
          >
            Simular éxito
          </button>
        ) : null}
      </div>
    );
  },
}));

const { default: CreateEntityButton } = await import('../CreateEntityButton');

describe('CreateEntityButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    document.body.innerHTML = '';
  });

  it('(a) renders a "+ Nuevo" trigger button', () => {
    render(
      withPermissions(
        <CreateEntityButton objectKey="Order" slug="orders" fields={[]} />,
      ),
    );

    const button = screen.getByRole('button', { name: /\+ Nuevo/i });
    expect(button).toBeTruthy();
  });

  it('(b) clicking the trigger opens the modal in create mode', () => {
    render(
      withPermissions(
        <CreateEntityButton objectKey="Order" slug="orders" fields={[]} />,
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: /\+ Nuevo/i }));

    const modal = screen.getByTestId('entity-form-modal');
    expect(modal).toBeTruthy();
    expect(modal.getAttribute('data-mode')).toBe('create');
    expect(modal.getAttribute('data-object-key')).toBe('Order');
    expect(modal.getAttribute('data-slug')).toBe('orders');
  });

  it('(c) clicking Cancel inside the modal closes without submitting', () => {
    render(
      withPermissions(
        <CreateEntityButton objectKey="Order" slug="orders" fields={[]} />,
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: /\+ Nuevo/i }));
    expect(screen.getByTestId('entity-form-modal')).toBeTruthy();

    fireEvent.click(screen.getByTestId('modal-cancel'));

    expect(screen.queryByTestId('entity-form-modal')).toBeNull();
  });

  it('(d) modal is closed by default before any interaction', () => {
    render(
      withPermissions(
        <CreateEntityButton objectKey="Order" slug="orders" fields={[]} />,
      ),
    );

    expect(screen.queryByTestId('entity-form-modal')).toBeNull();
  });

  it('hides "+ Nuevo" when canCreate is false', () => {
    render(
      withPermissions(
        <CreateEntityButton objectKey="Order" slug="orders" fields={[]} />,
        { canCreate: false },
      ),
    );

    expect(screen.queryByRole('button', { name: /\+ Nuevo/i })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// FE-005 — Toast on CreateEntityButton success.
// ---------------------------------------------------------------------------

const mockToast = vi.fn();

vi.mock('@/core/components/ui/Toast', () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  useToast: () => ({ toast: mockToast }),
}));

vi.mock('@/core/lib/registry/entityLabels', () => ({
  singularLabelEs: (apiName: string) => {
    if (apiName === 'Order') return 'pedido';
    if (apiName === 'Customer') return 'cliente';
    return apiName.toLowerCase();
  },
}));

describe('CreateEntityButton — FE-005 toast on success', () => {
  beforeEach(() => {
    cleanup();
    mockToast.mockReset();
  });

  it('emits exactly one success toast with "creado" copy when the modal reports success', async () => {
    render(
      withPermissions(
        <CreateEntityButton objectKey="Order" slug="orders" fields={[]} />,
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: /\+ Nuevo/i }));
    // The mock EntityFormModal exposes a button that fires onSuccess.
    fireEvent.click(screen.getByTestId('modal-fire-success'));

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledTimes(1);
    });
    expect(mockToast).toHaveBeenCalledWith({
      type: 'success',
      title: 'Pedido creado',
    });
  });

  it('emits no "guardado" toast — only "creado" from CreateEntityButton', async () => {
    render(
      withPermissions(
        <CreateEntityButton objectKey="Order" slug="orders" fields={[]} />,
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: /\+ Nuevo/i }));
    fireEvent.click(screen.getByTestId('modal-fire-success'));

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalled();
    });
    const titles = mockToast.mock.calls.map(([arg]) => arg.title);
    // No "guardado" toast should fire — CreateEntityButton is the single
    // source of truth for the success copy.
    expect(
      titles.some(
        (t: unknown) => typeof t === 'string' && /guardado/i.test(t),
      ),
    ).toBe(false);
  });

  it('imports useToast + singularLabelEs for FE-005', () => {
    // Wiring verification: the source file must reference the toast helper.
    const source = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'CreateEntityButton.tsx'),
      'utf-8',
    );
    expect(source).toMatch(/useToast/);
    expect(source).toMatch(/singularLabelEs/);
    expect(source).toMatch(/toast\(\{[^}]*type:\s*['"]success/);
  });

  it('emits exactly one "Cliente creado" toast for a different objectKey (no double toast)', async () => {
    // Triangulation: the no-double-toast contract must hold for every
    // entity type, not just Order. CreateEntityButton is the single
    // source of truth regardless of objectKey.
    render(
      withPermissions(
        <CreateEntityButton
          objectKey="Customer"
          slug="customers"
          fields={[]}
        />,
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: /\+ Nuevo/i }));
    fireEvent.click(screen.getByTestId('modal-fire-success'));

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledTimes(1);
    });
    expect(mockToast).toHaveBeenCalledWith({
      type: 'success',
      title: 'Cliente creado',
    });
  });
});
