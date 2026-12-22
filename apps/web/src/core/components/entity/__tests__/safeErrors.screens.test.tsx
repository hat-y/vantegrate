// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const toast = vi.fn();
const refresh = vi.fn();
const deleteEntity = vi.fn();
const restoreEntity = vi.fn();
const bulkDeleteEntities = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/core/components/ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/core/components/ui/ConfirmDialog', () => ({
  useConfirm: () => ({ showConfirm: async () => true, dialog: null }),
}));
vi.mock('../DeleteEntityButton.actions', () => ({ deleteEntity }));
vi.mock('../RestoreEntityButton.actions', () => ({ restoreEntity }));
vi.mock('../BulkDelete.actions', () => ({ bulkDeleteEntities }));
vi.mock('../PermissionProvider', () => ({
  usePermissions: () => ({ canDelete: true, grants: [] }),
}));

const { default: DeleteEntityButton } = await import('../DeleteEntityButton');
const { default: RestoreEntityButton } = await import('../RestoreEntityButton');
const { default: EntityListBulkTable } = await import('../EntityListBulkTable');

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

const lastToast = () => toast.mock.calls.at(-1)![0] as { type: string; description: string };

describe('record actions answer their failure in Spanish', () => {
  it('delete shows the reason the action returns', async () => {
    deleteEntity.mockResolvedValue({ error: 'El registro está en uso.' });
    render(<DeleteEntityButton apiName="Product" recordId="r1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(lastToast()).toMatchObject({ type: 'error', description: 'El registro está en uso.' });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('restore shows the reason the action returns', async () => {
    restoreEntity.mockResolvedValue({ error: 'El registro ya está activo.' });
    render(<RestoreEntityButton apiName="Product" recordId="r1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar' }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(lastToast()).toMatchObject({ type: 'error', description: 'El registro ya está activo.' });
  });

  it('bulk delete that never reaches the server says so and keeps the selection', async () => {
    bulkDeleteEntities.mockRejectedValue(new TypeError('Failed to fetch'));
    render(
      <EntityListBulkTable
        objectKey="Product"
        columnCount={1}
        headerCells={<th>Nombre</th>}
        rows={[{ record: { id: 'r1', data: {} } as never, cells: <td>Uno</td>, actions: <td /> }]}
      />,
    );
    fireEvent.click(screen.getAllByRole('checkbox').at(-1)!);
    fireEvent.click(screen.getByRole('button', { name: /eliminar/i }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(lastToast().type).toBe('error');
    expect(lastToast().description).not.toContain('fetch');
    expect(screen.getByTestId('entity-list-bulk-bar')).toBeTruthy();
  });
});
