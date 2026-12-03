// @vitest-environment jsdom

/**
 * Regression: Eliminar from the overflow menu used to mount DeleteEntityButton
 * inside the portal. Confirming the dialog fired document mousedown → menu
 * closed → DeleteEntityButton unmounted → soft-delete never ran.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ToastProvider } from '@/core/components/ui/Toast';
import {
  PermissionProvider,
  type PermissionContextValue,
} from '../PermissionProvider';

const refresh = vi.fn();
const deleteEntity = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('../DeleteEntityButton.actions', () => ({
  deleteEntity,
}));

const { default: EntityActionsMenu } = await import('../EntityActionsMenu');

const ALL_ALLOWED: PermissionContextValue = {
  apiName: 'Customer',
  canRead: true,
  canCreate: true,
  canEdit: true,
  canDelete: true,
  profile: 'admin',
};

function renderMenu() {
  return render(
    <ToastProvider>
      <PermissionProvider value={ALL_ALLOWED}>
        <EntityActionsMenu
          apiName="Customer"
          recordId="rec-delete-me"
          onEdit={() => undefined}
        />
      </PermissionProvider>
    </ToastProvider>,
  );
}

describe('EntityActionsMenu delete confirm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deleteEntity.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it('soft-deletes after confirming even though the menu closes first', async () => {
    renderMenu();

    fireEvent.click(screen.getByTestId('entity-actions-trigger'));
    fireEvent.click(screen.getByTestId('entity-actions-delete'));

    const confirm = await screen.findByTestId('confirm-dialog');
    const confirmBtn = Array.from(confirm.querySelectorAll('button')).find(
      (btn) => btn.textContent === 'Eliminar',
    );
    expect(confirmBtn).toBeTruthy();
    fireEvent.click(confirmBtn!);

    await waitFor(() => {
      expect(deleteEntity).toHaveBeenCalledWith({
        apiName: 'Customer',
        recordId: 'rec-delete-me',
      });
    });
    expect(refresh).toHaveBeenCalled();
  });
});
