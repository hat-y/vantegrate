// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// EntityDetailView.test.tsx — client-side wrapper for the view-mode detail
// page that owns the edit modal.
//
// The component owns modal state and forwards the data EntityScreen has
// already fetched into the new EntityDetailLayout (header + grid + sidebar)
// and the EntityFormModal. The tests assert:
//   (a) The detail layout is rendered.
//   (b) The Editar button is a <button>, NOT a <Link>.
//   (c) Clicking Editar opens the edit modal in 'edit' mode.
//   (d) Closing the modal returns to the detail layout.
//   (e) The modal is closed by default.
//   (f) RestoreEntityButton is shown on the detail surface when the record
//       has `deletedAt` set (soft-delete tombstone is recoverable).
//   (g) RestoreEntityButton is NOT shown for active records.
//   (h) RestoreEntityButton is NOT shown when the record is null.
// ---------------------------------------------------------------------------

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

// RestoreEntityButton pulls in ConfirmDialog + Toast; mock both so the
// detail-view wiring tests don't depend on a provider.
vi.mock('@/core/components/ui/ConfirmDialog', () => ({
  useConfirm: () => ({ showConfirm: vi.fn().mockResolvedValue(true), dialog: null }),
}));

vi.mock('@/core/components/ui/Toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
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
    recordId,
    onClose,
  }: {
    open: boolean;
    onClose: () => void;
    mode: 'create' | 'edit';
    objectKey: string;
    slug: string;
    recordId?: string;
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
        data-record-id={recordId ?? ''}
      >
        <button type="button" onClick={onClose} data-testid="modal-cancel">
          Cancelar
        </button>
      </div>
    );
  },
}));

// Mock the new EntityDetailLayout so the tests can assert on a stable
// testid without coupling to its internal structure.
vi.mock('@/core/components/entity/EntityDetailLayout', () => ({
  default: function MockEntityDetailLayout({
    onEditClick,
  }: {
    onEditClick?: () => void;
  }) {
    return (
      <div data-testid="mock-entity-detail-layout">
        <button
          type="button"
          onClick={() => onEditClick?.()}
          data-testid="mock-edit-button"
        >
          Editar
        </button>
      </div>
    );
  },
}));

const { default: EntityDetailView } = await import('../EntityDetailView');
import { withPermissions } from './permissionTestUtils';

const deletedRecord = {
  id: 'rec-42',
  objectId: 'obj-1',
  data: { Name: 'ACME' },
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
  deletedAt: '2024-01-02T00:00:00.000Z',
  createdBy: 'alice',
  lastModifiedBy: 'alice',
} as const;

const activeRecord = {
  ...deletedRecord,
  deletedAt: null,
} as const;

describe('EntityDetailView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('(a) renders the detail layout', () => {
    render(
      withPermissions(
        <EntityDetailView
          objectKey="Order"
          slug="orders"
          recordId="rec-42"
          record={null}
          fields={[]}
        />,
      ),
    );

    expect(screen.getByTestId('mock-entity-detail-layout')).toBeTruthy();
  });

  it('(b) does NOT render an <a> edit link; uses a button instead', () => {
    render(
      withPermissions(
        <EntityDetailView
          objectKey="Order"
          slug="orders"
          recordId="rec-42"
          record={null}
          fields={[]}
        />,
      ),
    );

    // The legacy detail page used a <Link> with href containing ?mode=edit.
    // Confirm no such anchor exists.
    const editLinks = document.querySelectorAll('a[href*="mode=edit"]');
    expect(editLinks.length).toBe(0);

    // Confirm the Editar trigger button exists.
    expect(screen.getByTestId('mock-edit-button')).toBeTruthy();
  });

  it('(c) clicking Editar opens the edit modal', () => {
    render(
      withPermissions(
        <EntityDetailView
          objectKey="Order"
          slug="orders"
          recordId="rec-42"
          record={null}
          fields={[]}
        />,
      ),
    );

    fireEvent.click(screen.getByTestId('mock-edit-button'));

    const modal = screen.getByTestId('entity-form-modal');
    expect(modal).toBeTruthy();
    expect(modal.getAttribute('data-mode')).toBe('edit');
    expect(modal.getAttribute('data-record-id')).toBe('rec-42');
  });

  it('(d) cancelling the modal returns to detail layout', () => {
    render(
      withPermissions(
        <EntityDetailView
          objectKey="Order"
          slug="orders"
          recordId="rec-42"
          record={null}
          fields={[]}
        />,
      ),
    );

    fireEvent.click(screen.getByTestId('mock-edit-button'));
    expect(screen.getByTestId('entity-form-modal')).toBeTruthy();

    fireEvent.click(screen.getByTestId('modal-cancel'));
    expect(screen.queryByTestId('entity-form-modal')).toBeNull();
    // The detail layout is still rendered.
    expect(screen.getByTestId('mock-entity-detail-layout')).toBeTruthy();
  });

  it('(e) modal is closed by default', () => {
    render(
      withPermissions(
        <EntityDetailView
          objectKey="Order"
          slug="orders"
          recordId="rec-42"
          record={null}
          fields={[]}
        />,
      ),
    );

    expect(screen.queryByTestId('entity-form-modal')).toBeNull();
  });

  it('(f) renders RestoreEntityButton when record.deletedAt is set', () => {
    render(
      withPermissions(
        <EntityDetailView
          objectKey="Order"
          slug="orders"
          recordId="rec-42"
          record={deletedRecord}
          fields={[]}
        />,
      ),
    );

    const restore = screen.getByTestId('restore-entity-button');
    expect(restore).toBeTruthy();
    expect(restore.getAttribute('data-api-name')).toBe('Order');
    expect(restore.getAttribute('data-record-id')).toBe('rec-42');
  });

  it('(g) does NOT render RestoreEntityButton when record is active', () => {
    render(
      withPermissions(
        <EntityDetailView
          objectKey="Order"
          slug="orders"
          recordId="rec-42"
          record={activeRecord}
          fields={[]}
        />,
      ),
    );

    expect(screen.queryByTestId('restore-entity-button')).toBeNull();
  });

  it('(h) does NOT render RestoreEntityButton when record is null', () => {
    render(
      withPermissions(
        <EntityDetailView
          objectKey="Order"
          slug="orders"
          recordId="rec-42"
          record={null}
          fields={[]}
        />,
      ),
    );

    expect(screen.queryByTestId('restore-entity-button')).toBeNull();
  });
});