// @vitest-environment jsdom

import React from 'react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const refresh = vi.fn();
const restoreEntity = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
}));

vi.mock('../RestoreEntityButton.actions', () => ({
  restoreEntity,
}));

const showConfirm = vi.fn(async () => true);

vi.mock('@/core/components/ui/ConfirmDialog', () => ({
  useConfirm: () => ({ showConfirm, dialog: null }),
}));

const toast = vi.fn();

vi.mock('@/core/components/ui/Toast', () => ({
  useToast: () => ({ toast }),
}));

const { default: RestoreEntityButton } = await import('../RestoreEntityButton');

describe('RestoreEntityButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    showConfirm.mockResolvedValue(true);
    restoreEntity.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('restores the record and refreshes after confirmation', async () => {
    render(<RestoreEntityButton apiName="Product" recordId="record-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Restaurar' }));

    await waitFor(() => {
      expect(restoreEntity).toHaveBeenCalledWith({
        apiName: 'Product',
        recordId: 'record-1',
      });
      expect(refresh).toHaveBeenCalledOnce();
    });
  });

  it('uses the in-app ConfirmDialog instead of native window.confirm', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    render(<RestoreEntityButton apiName="Product" recordId="record-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Restaurar' }));

    await waitFor(() => {
      expect(showConfirm).toHaveBeenCalledTimes(1);
    });
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('marks the ConfirmDialog as non-destructive (restore is reversible)', async () => {
    render(<RestoreEntityButton apiName="Product" recordId="record-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Restaurar' }));

    await waitFor(() => {
      expect(showConfirm).toHaveBeenCalled();
    });
    const call = (showConfirm.mock.calls[0] as unknown[] | undefined)?.[0] as Record<string, unknown> | undefined;
    expect(call!.destructive).not.toBe(true);
  });

  it('does not restore when the ConfirmDialog is declined', async () => {
    showConfirm.mockResolvedValueOnce(false);
    render(<RestoreEntityButton apiName="Product" recordId="record-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Restaurar' }));

    await waitFor(() => {
      expect(showConfirm).toHaveBeenCalledTimes(1);
    });
    expect(restoreEntity).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('shows a success toast after a successful restore', async () => {
    render(<RestoreEntityButton apiName="Product" recordId="record-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Restaurar' }));

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'success' }),
      );
    });
  });

  it('surfaces backend errors via Toast (error type) instead of window.alert', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    restoreEntity.mockRejectedValueOnce(
      new Error('No se puede restaurar un registro activo.'),
    );

    render(<RestoreEntityButton apiName="Product" recordId="record-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar' }));

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'error',
          description: 'No se puede restaurar un registro activo.',
        }),
      );
    });
    expect(alertSpy).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('marks the button aria-busy and disabled while the restore is in flight', async () => {
    let resolveRestore: (() => void) | undefined;
    restoreEntity.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveRestore = resolve;
        }),
    );

    render(<RestoreEntityButton apiName="Product" recordId="record-1" />);
    const button = screen.getByRole('button', { name: 'Restaurar' });
    fireEvent.click(button);

    await waitFor(() => {
      expect(button.getAttribute('aria-busy')).toBe('true');
    });
    expect((button as HTMLButtonElement).disabled).toBe(true);

    resolveRestore?.();
    await waitFor(() => {
      expect(button.getAttribute('aria-busy')).toBe('false');
    });
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });
});