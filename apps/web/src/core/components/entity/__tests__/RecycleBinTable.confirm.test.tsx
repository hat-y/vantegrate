// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// The bin must show a REAL confirm dialog (useConfirm is NOT mocked here): the
// hook only returns the dialog element, the caller has to render it. Regression
// for the e2e "Restaurar shows no confirm-dialog and restores nothing".
// ---------------------------------------------------------------------------

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { refresh, restoreEntity } = vi.hoisted(() => ({ refresh: vi.fn(), restoreEntity: vi.fn() }));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('../RestoreEntityButton.actions', () => ({ restoreEntity }));
vi.mock('@/core/components/ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import RecycleBinTable from '../RecycleBinTable';
import { withPermissions } from './permissionTestUtils';

const rows = [{ id: 'rec-1', name: 'Ana', deletedAtLabel: '10 mar 2025' }];

describe('RecycleBinTable restore confirm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    restoreEntity.mockResolvedValue(undefined);
  });
  afterEach(cleanup);

  it('shows the confirm dialog on Restaurar and restores only after confirming', async () => {
    render(withPermissions(<RecycleBinTable objectKey="Customer" rows={rows} />, { canDelete: true }));

    fireEvent.click(screen.getByRole('button', { name: 'Restaurar' }));
    const dialog = await screen.findByTestId('confirm-dialog');
    expect(dialog).toBeTruthy();
    expect(restoreEntity).not.toHaveBeenCalled();

    const confirm = dialog.querySelectorAll('button')[1] as HTMLButtonElement;
    expect(confirm.textContent).toBe('Restaurar');
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(restoreEntity).toHaveBeenCalledWith({ apiName: 'Customer', recordId: 'rec-1' }),
    );
    await waitFor(() => expect(screen.queryByTestId('recycle-bin-row')).toBeNull());
  });

  it('cancelling the dialog restores nothing', async () => {
    render(withPermissions(<RecycleBinTable objectKey="Customer" rows={rows} />, { canDelete: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar' }));
    const dialog = await screen.findByTestId('confirm-dialog');
    fireEvent.click(dialog.querySelectorAll('button')[0] as HTMLButtonElement);
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).toBeNull());
    expect(restoreEntity).not.toHaveBeenCalled();
    expect(screen.getByTestId('recycle-bin-row')).toBeTruthy();
  });
});
