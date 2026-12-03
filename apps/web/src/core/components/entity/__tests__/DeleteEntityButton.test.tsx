// @vitest-environment jsdom

import React from 'react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const refresh = vi.fn();
const deleteEntity = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
}));

vi.mock('../DeleteEntityButton.actions', () => ({
  deleteEntity,
}));

// Mock the shared useConfirm hook so we can assert the button delegates to it
// instead of native window.confirm. The dialog node returned by the hook is
// captured so tests can also assert it is rendered.
const showConfirm = vi.fn(async () => true);

vi.mock('@/core/components/ui/ConfirmDialog', () => ({
  useConfirm: () => ({ showConfirm, dialog: null }),
}));

// Mock the shared useToast hook so we can assert success/error feedback is
// routed through it (replaces window.alert).
const toast = vi.fn();

vi.mock('@/core/components/ui/Toast', () => ({
  useToast: () => ({ toast }),
}));

const { default: DeleteEntityButton } = await import('../DeleteEntityButton');

describe('DeleteEntityButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    showConfirm.mockResolvedValue(true);
    deleteEntity.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('soft-deletes the record and refreshes after confirmation', async () => {
    render(<DeleteEntityButton apiName="Product" recordId="record-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));

    await waitFor(() => {
      expect(deleteEntity).toHaveBeenCalledWith({
        apiName: 'Product',
        recordId: 'record-1',
      });
      expect(refresh).toHaveBeenCalledOnce();
    });
  });

  it('uses the in-app ConfirmDialog instead of native window.confirm', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    render(<DeleteEntityButton apiName="Product" recordId="record-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));

    await waitFor(() => {
      expect(showConfirm).toHaveBeenCalledTimes(1);
    });
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('shows a destructive ConfirmDialog with the expected title/message', async () => {
    render(<DeleteEntityButton apiName="Product" recordId="record-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));

    await waitFor(() => {
      expect(showConfirm).toHaveBeenCalled();
    });
    const call = (showConfirm.mock.calls[0] as unknown[] | undefined)?.[0] as
      | Record<string, unknown>
      | undefined;
    expect(call).toBeDefined();
    expect(call!.destructive).toBe(true);
    expect(typeof call!.title).toBe('string');
    expect((call!.title as string).length).toBeGreaterThan(0);
    expect(call!.message).toBeDefined();
    expect(typeof call!.confirmLabel).toBe('string');
  });

  it('does not delete when the ConfirmDialog is declined', async () => {
    showConfirm.mockResolvedValueOnce(false);
    render(<DeleteEntityButton apiName="Product" recordId="record-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));

    await waitFor(() => {
      expect(showConfirm).toHaveBeenCalledTimes(1);
    });
    expect(deleteEntity).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('shows a success toast after a successful delete', async () => {
    render(<DeleteEntityButton apiName="Product" recordId="record-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'success' }),
      );
    });
  });

  it('surfaces backend errors via Toast instead of window.alert', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    deleteEntity.mockRejectedValueOnce(
      new Error('No se puede eliminar un registro activo.'),
    );

    render(<DeleteEntityButton apiName="Product" recordId="record-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'error',
          description: 'No se puede eliminar un registro activo.',
        }),
      );
    });
    expect(alertSpy).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('marks the button aria-busy and disabled while the delete is in flight', async () => {
    let resolveDelete: (() => void) | undefined;
    deleteEntity.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveDelete = resolve;
        }),
    );

    render(<DeleteEntityButton apiName="Product" recordId="record-1" />);
    const button = screen.getByRole('button', { name: 'Eliminar' });
    fireEvent.click(button);

    await waitFor(() => {
      expect(button.getAttribute('aria-busy')).toBe('true');
    });
    expect((button as HTMLButtonElement).disabled).toBe(true);

    resolveDelete?.();
    await waitFor(() => {
      expect(button.getAttribute('aria-busy')).toBe('false');
    });
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });
});
