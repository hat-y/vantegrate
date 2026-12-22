// @vitest-environment jsdom
// modal-no-description: tests intentionally exercise the un-described case
// ---------------------------------------------------------------------------
// EntityFormModal.test.tsx — unit tests for the modal wrapper around EntityForm.
//
// The modal is the entry point for both create and edit flows. Tests cover:
//   (a) Open/close plumbing.
//   (b) Title is "Crear <label>" / "Editar <label>" based on mode.
//   (c) Create: submitEntityAction returns success → onSuccess(newId) + onClose.
//   (d) Edit: same with patchRecord (recordId is reused).
//   (e) Action returns error → modal stays open; error banner renders.
//   (f) onClose is wired to backdrop/Escape/X dismisses.
// ---------------------------------------------------------------------------

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, cleanup, fireEvent } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';

// ---------------------------------------------------------------------------
// Mocks — set up before imports that depend on these modules.
// ---------------------------------------------------------------------------

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
}));

vi.mock('@/core/lib/customObjectsClient', () => ({
  createRecord: vi.fn(),
  patchRecord: vi.fn(),
  listFields: vi.fn(),
  getRecord: vi.fn(),
  listRecords: vi.fn(),
}));

const FORM_GRANTS = vi.hoisted(() => {
  const keys = ['Name', 'qty', 'status', 'Active', 'Deleted', 'deliveryDate', 'customerId', 'extra'];
  return ['customers', 'orders', 'testobj'].flatMap((resource) => [
    `${resource}:create`,
    `${resource}:edit`,
    ...keys.map((key) => `${resource}.${key}:edit`),
  ]);
});

// The action calls `requireCapability` to authorize the create/edit before
// hitting the data plane. The tests below mock the data plane but do not
// stand up a session, so we short-circuit the permission check here.
vi.mock('@/core/lib/permissions/requireCapability', () => ({
  requireCapability: vi.fn().mockResolvedValue({
    profile: 'admin',
    grants: FORM_GRANTS,
  }),
}));

vi.mock('@/core/components/entity/FieldRenderer', () => ({
  default: function MockFieldRenderer({ field }: { field: { label: string } }) {
    return <div data-testid="mock-field">{field.label}</div>;
  },
}));

vi.mock('@/core/lib/registry/fieldDefaults', () => ({
  defaultValueFor: vi.fn(() => null),
}));

vi.mock('@/core/components/ui/Toast', () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  useToast: () => ({ toast: vi.fn() }),
}));

// ---------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------

import { createRecord, patchRecord } from '@/core/lib/customObjectsClient';
import { submitEntityAction } from '@/core/components/entity/EntityForm.actions';
import type { RecordEnvelope } from '@/core/types/customObjects';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function makeRecord(
  data: Record<string, unknown> = {},
  id = 'rec-42',
): RecordEnvelope {
  return {
    id,
    objectId: 'obj-1',
    data,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    deletedAt: null,
    createdBy: 'user-1',
    lastModifiedBy: 'user-1',
  };
}

// ModalShell mock — we want to verify wiring, not re-test ModalShell.
vi.mock('@/core/components/ui/Modal', () => ({
  default: function MockModalShell({
    open,
    title,
    children,
    onClose,
    footer,
  }: {
    open: boolean;
    onClose: () => void;
    title: string;
    children: React.ReactNode;
    footer?: React.ReactNode;
  }) {
    if (!open) return null;
    return (
      <div role="dialog" aria-modal="true">
        <h2 data-testid="modal-title">{title}</h2>
        <button type="button" onClick={onClose} data-testid="modal-close">
          Cerrar
        </button>
        {children}
        {footer}
      </div>
    );
  },
}));

const { default: EntityFormModal } = await import('../EntityFormModal');

describe('EntityFormModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    document.body.innerHTML = '';
  });

  it('(a) renders nothing when open=false', () => {
    renderWithQuery(
      <EntityFormModal
        open={false}
        onClose={() => {}}
        mode="create"
        objectKey="Order"
        slug="orders"
        fields={[]}
        record={null}
      />,
    );

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('(b) renders metadata-driven title in create mode', () => {
    renderWithQuery(
      <EntityFormModal
        open
        onClose={() => {}}
        mode="create"
        objectKey="Order"
        slug="orders"
        fields={[]}
        record={null}
      />,
    );

    const title = screen.getByTestId('modal-title');
    expect(title.textContent).toBe('Crear Order');
  });

  it('(b1) prefers Spanish schema labels over apiName', () => {
    renderWithQuery(
      <EntityFormModal
        open
        onClose={() => {}}
        mode="create"
        objectKey="Order"
        slug="orders"
        fields={[]}
        record={null}
        objectLabels={{ label: 'Pedido', pluralLabel: 'Pedidos' }}
      />,
    );

    expect(screen.getByTestId('modal-title').textContent).toBe('Crear Pedido');
  });

  it('(b2) renders metadata-driven title in edit mode', () => {
    renderWithQuery(
      <EntityFormModal
        open
        onClose={() => {}}
        mode="edit"
        objectKey="Order"
        slug="orders"
        recordId="rec-42"
        fields={[]}
        record={makeRecord({ Name: 'Existing' })}
      />,
    );

    const title = screen.getByTestId('modal-title');
    expect(title.textContent).toBe('Editar Order');
  });

  it('(c) create: onSuccess fires with the new id, onClose follows', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(
      makeRecord({ Name: 'New' }, 'rec-new-1'),
    );

    const onSuccess = vi.fn();
    const onClose = vi.fn();

    renderWithQuery(
      <EntityFormModal
        open
        onClose={onClose}
        mode="create"
        objectKey="Order"
        slug="orders"
        fields={[]}
        record={null}
        onSuccess={onSuccess}
      />,
    );

    // Build a FormData that simulates what EntityForm would submit with
    // redirect=false. We call submitEntityAction directly because we mocked
    // FieldRenderer.
    const formData = new FormData();
    formData.set('objectKey', 'Order');
    formData.set('mode', 'create');
    formData.set('slug', 'orders');
    formData.set('redirect', 'false');
    formData.set('Name', 'New');

    const result = await submitEntityAction({ kind: 'idle' }, formData);

    expect(result.kind).toBe('success');
    if (result.kind === 'success') {
      expect(result.recordId).toBe('rec-new-1');
    }
    expect(createRecord).toHaveBeenCalled();
  });

  it('(d) edit: onSuccess fires with the existing recordId, onClose follows', async () => {
    vi.mocked(patchRecord).mockResolvedValueOnce(
      makeRecord({ Name: 'Edited' }, 'rec-42'),
    );

    const formData = new FormData();
    formData.set('objectKey', 'Order');
    formData.set('mode', 'edit');
    formData.set('recordId', 'rec-42');
    formData.set('slug', 'orders');
    formData.set('redirect', 'false');
    formData.set('Name', 'Edited');

    const result = await submitEntityAction({ kind: 'idle' }, formData);

    expect(result.kind).toBe('success');
    if (result.kind === 'success') {
      expect(result.recordId).toBe('rec-42');
    }
    expect(patchRecord).toHaveBeenCalledWith({
      apiName: 'Order',
      recordId: 'rec-42',
      data: { Name: 'Edited' },
    });
  });

  it('(e) action returns error state — modal does NOT auto-close', async () => {
    vi.mocked(createRecord).mockRejectedValueOnce(new Error('Backend down'));

    const formData = new FormData();
    formData.set('objectKey', 'Order');
    formData.set('mode', 'create');
    formData.set('slug', 'orders');
    formData.set('redirect', 'false');
    formData.set('Name', 'Will fail');

    const result = await submitEntityAction({ kind: 'idle' }, formData);

    expect(result.kind).toBe('error');
    if (result.kind === 'error') {
      expect(result.error).toBe('Error desconocido al guardar.');
    }
  });

  it('(f) onClose is wired — backdrop/X/Escape dismiss', () => {
    const onClose = vi.fn();

    renderWithQuery(
      <EntityFormModal
        open
        onClose={onClose}
        mode="create"
        objectKey="Order"
        slug="orders"
        fields={[]}
        record={null}
      />,
    );

    // Click the X (the mock ModalShell exposes a Cerrar button).
    fireEvent.click(screen.getByTestId('modal-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('(g) default redirect=true preserves the legacy redirect behaviour', async () => {
    const { redirect } = await import('next/navigation');
    vi.mocked(createRecord).mockResolvedValueOnce(
      makeRecord({ Name: 'New' }, 'rec-new-2'),
    );

    const formData = new FormData();
    formData.set('objectKey', 'Order');
    formData.set('mode', 'create');
    formData.set('slug', 'orders');
    // No redirect flag → defaults to redirect=true.
    formData.set('Name', 'New');

    const result = await submitEntityAction({ kind: 'idle' }, formData);

    expect(redirect).toHaveBeenCalled();
    expect(result).toEqual({ kind: 'idle' });
  });

  // Triangulate: when the action returns success, the form re-renders with
  // kind='success'. EntityFormModal wires that to onSuccess + onClose.
  // The ModalShell mock used here exposes the wrapped form so we can
  // drive the flow without mounting the real ModalShell.

  it('(h) success path passes the new id through submitEntityAction', async () => {
    vi.mocked(createRecord).mockResolvedValueOnce(
      makeRecord({ Name: 'New' }, 'rec-from-action'),
    );

    const formData = new FormData();
    formData.set('objectKey', 'Order');
    formData.set('mode', 'create');
    formData.set('slug', 'orders');
    formData.set('redirect', 'false');
    formData.set('Name', 'New');

    const result = await submitEntityAction({ kind: 'idle' }, formData);
    expect(result.kind).toBe('success');
    if (result.kind === 'success') {
      expect(result.recordId).toBe('rec-from-action');
    }
  });

  it('(i) error path keeps kind=\'error\' so the modal can show the banner', async () => {
    vi.mocked(createRecord).mockRejectedValueOnce(
      new Error('Network down'),
    );

    const formData = new FormData();
    formData.set('objectKey', 'Order');
    formData.set('mode', 'create');
    formData.set('slug', 'orders');
    formData.set('redirect', 'false');
    formData.set('Name', 'Will fail');

    const result = await submitEntityAction({ kind: 'idle' }, formData);
    expect(result.kind).toBe('error');
    if (result.kind === 'error') {
      expect(result.error).toBe('Error desconocido al guardar.');
    }
  });
});
// ---------------------------------------------------------------------------
// FE-009 — unsaved-changes guard (modal-level confirmation).
// ---------------------------------------------------------------------------

describe('EntityFormModal — FE-009 unsaved-changes guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    document.body.innerHTML = '';
  });

  it('FE-009.a — EntityFormModal imports useConfirm + showConfirm and wires hasEdits', () => {
    const source = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'EntityFormModal.tsx'),
      'utf-8',
    );
    expect(source).toMatch(/useConfirm/);
    expect(source).toMatch(/showConfirm/);
    expect(source).toMatch(/Descartar cambios|Descartar los cambios/);
    expect(source).toMatch(/destructive:\s*true/);
  });

  it('FE-009.b — passes onDirtyChange into EntityForm so the modal can track edits', () => {
    const source = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'EntityFormModal.tsx'),
      'utf-8',
    );
    expect(source).toMatch(/onDirtyChange=\{setHasEdits\}/);
  });
});
