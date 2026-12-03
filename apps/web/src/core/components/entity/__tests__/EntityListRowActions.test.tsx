// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { FieldDefinition, RecordEnvelope } from '@/custom/types/customObjects';
import {
  PermissionProvider,
  type PermissionContextValue,
} from '../PermissionProvider';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('@/core/components/ui/ConfirmDialog', () => ({
  useConfirm: () => ({
    showConfirm: vi.fn().mockResolvedValue(false),
    dialog: null,
  }),
}));

vi.mock('@/core/components/ui/Toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

vi.mock('../EntityFormModal', () => ({
  default: function MockModal({ open }: { open: boolean }) {
    return open ? <div data-testid="entity-form-modal" /> : null;
  },
}));

const { default: EntityListRowActions } = await import('../EntityListRowActions');

function makeRecord(): RecordEnvelope {
  return {
    id: 'rec-1',
    objectId: 'obj-1',
    data: { Name: 'Acme' },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    createdBy: 'u1',
    lastModifiedBy: 'u1',
  };
}

const fields: FieldDefinition[] = [];

function perms(
  overrides: Partial<PermissionContextValue> = {},
): PermissionContextValue {
  return {
    apiName: 'Customer',
    canRead: true,
    canCreate: true,
    canEdit: true,
    canDelete: true,
    profile: 'admin',
    ...overrides,
  };
}

function renderActions(value: PermissionContextValue) {
  return render(
    <PermissionProvider value={value}>
      <EntityListRowActions
        objectKey="Customer"
        slug="customers"
        fields={fields}
        record={makeRecord()}
      />
    </PermissionProvider>,
  );
}

describe('EntityListRowActions permissions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('shows Editar when canEdit is true', () => {
    renderActions(perms({ canEdit: true }));
    fireEvent.click(screen.getByTestId('entity-actions-trigger'));
    expect(screen.getByTestId('entity-actions-edit')).toBeTruthy();
  });

  it('hides Editar when canEdit is false', () => {
    renderActions(perms({ canEdit: false }));
    fireEvent.click(screen.getByTestId('entity-actions-trigger'));
    expect(screen.queryByTestId('entity-actions-edit')).toBeNull();
  });

  it('hides Eliminar when canDelete is false', () => {
    renderActions(perms({ canDelete: false, canEdit: true }));
    fireEvent.click(screen.getByTestId('entity-actions-trigger'));
    expect(screen.queryByTestId('entity-actions-delete')).toBeNull();
    expect(screen.queryByTestId('delete-entity-button')).toBeNull();
  });

  it('shows Eliminar in the menu when canDelete is true', () => {
    renderActions(perms({ canDelete: true, canEdit: true }));
    fireEvent.click(screen.getByTestId('entity-actions-trigger'));
    expect(screen.getByTestId('entity-actions-delete')).toBeTruthy();
  });

  it('hides the whole menu when neither edit nor delete is allowed', () => {
    renderActions(perms({ canEdit: false, canDelete: false }));
    expect(screen.queryByTestId('entity-actions-menu')).toBeNull();
  });
});
