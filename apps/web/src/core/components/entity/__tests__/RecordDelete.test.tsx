// @vitest-environment jsdom
/** Deleting from a record page leaves it; from a row it stays. Both say it once and can be undone. */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@/core/components/ui/Toast';
import { PermissionProvider } from '../PermissionProvider';

const router = { refresh: vi.fn(), push: vi.fn(), replace: vi.fn() };
const deleteEntity = vi.fn();
const restoreEntity = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('../DeleteEntityButton.actions', () => ({ deleteEntity }));
vi.mock('../RestoreEntityButton.actions', () => ({ restoreEntity }));

const { default: EntityActionsMenu } = await import('../EntityActionsMenu');
const { default: RememberList } = await import('../RememberList');

function renderMenu(props: Partial<React.ComponentProps<typeof EntityActionsMenu>> = {}) {
  return render(
    <ToastProvider>
      <PermissionProvider
        value={{ apiName: 'Order', canRead: true, canCreate: true, canEdit: true, canDelete: true, profile: 'admin' }}
      >
        <EntityActionsMenu apiName="Order" recordId="o-1" noun="Pedido" {...props} />
      </PermissionProvider>
    </ToastProvider>,
  );
}

async function deleteFromMenu() {
  fireEvent.click(screen.getByTestId('entity-actions-trigger'));
  fireEvent.click(screen.getByTestId('entity-actions-delete'));
  const dialog = await screen.findByTestId('confirm-dialog');
  const question = screen.getByRole('dialog').textContent;
  fireEvent.click(within(dialog).getByRole('button', { name: 'Eliminar' }));
  await waitFor(() => expect(deleteEntity).toHaveBeenCalledWith({ apiName: 'Order', recordId: 'o-1' }));
  return question;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
  deleteEntity.mockResolvedValue(undefined);
  restoreEntity.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('delete of a record', () => {
  it('asks about this object and says it goes to the bin', async () => {
    renderMenu();
    const question = await deleteFromMenu();
    expect(question).toContain('Eliminar pedido');
    expect(question).toContain('¿Eliminar este pedido? Lo vas a encontrar en la papelera.');
    expect(question).not.toContain('esta misma pantalla');
  });

  it('from its page goes to the list in place of the page, and says what was deleted', async () => {
    renderMenu({ listHref: '/sellium/orders' });
    await deleteFromMenu();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/sellium/orders'));
    expect(router.push).not.toHaveBeenCalled();
    expect(await screen.findByText('Pedido eliminado')).toBeDefined();
  });

  it('goes back to the list as it was left', async () => {
    window.history.replaceState(null, '', '/sellium/orders?page=2&sort=-total');
    render(<RememberList />);
    renderMenu({ listHref: '/sellium/orders' });
    await deleteFromMenu();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/sellium/orders?page=2&sort=-total'));
  });

  it('from a row or a related list stays where it is', async () => {
    renderMenu();
    await deleteFromMenu();
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('«Deshacer» restores it', async () => {
    renderMenu({ listHref: '/sellium/orders' });
    await deleteFromMenu();
    fireEvent.click(await screen.findByRole('button', { name: 'Deshacer' }));
    await waitFor(() => expect(restoreEntity).toHaveBeenCalledWith({ apiName: 'Order', recordId: 'o-1' }));
    expect(await screen.findByText('Pedido restaurado')).toBeDefined();
  });

  it('a restore that fails says why', async () => {
    restoreEntity.mockResolvedValue({ error: 'Ya existe otro con ese número.' });
    renderMenu();
    await deleteFromMenu();
    fireEvent.click(await screen.findByRole('button', { name: 'Deshacer' }));
    expect(await screen.findByText('Ya existe otro con ese número.')).toBeDefined();
  });

  it('a restore refused because the company is busy can be tried again from the notice', async () => {
    const busy = 'Estamos guardando otros datos en este momento. Probá de nuevo en unos segundos. No se guardó nada.';
    restoreEntity.mockResolvedValueOnce({ error: busy }).mockResolvedValueOnce(undefined);
    renderMenu();
    await deleteFromMenu();
    fireEvent.click(await screen.findByRole('button', { name: 'Deshacer' }));
    expect(await screen.findByText(busy)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Pedido restaurado')).toBeDefined();
    expect(restoreEntity).toHaveBeenCalledTimes(2);
  });

  it('agrees with the gender of the object, and names none for one it does not know', async () => {
    renderMenu({ noun: 'Categoría' });
    expect(await deleteFromMenu()).toContain('¿Eliminar esta categoría? La vas a encontrar en la papelera.');
    expect(await screen.findByText('Categoría eliminada')).toBeDefined();
    cleanup();
    vi.clearAllMocks();
    renderMenu({ noun: 'Sucursal' });
    expect(await deleteFromMenu()).toContain('¿Eliminar este registro? Lo vas a encontrar en la papelera.');
    expect(await screen.findByText('Se eliminó sucursal')).toBeDefined();
  });
});
