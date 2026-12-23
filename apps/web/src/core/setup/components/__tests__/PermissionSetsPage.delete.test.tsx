// @vitest-environment jsdom
// T4 / S8, L8: Eliminar dialog (with people, without people, last administrator) and its toasts.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithQuery as render } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { admins, json, sellers, stubApi, type Calls } from '../permission-sets/__tests__/harness';

const nav = vi.hoisted(() => ({
  router: { push: () => {}, replace: () => {} },
  params: new URLSearchParams(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useSearchParams: () => nav.params,
}));
vi.mock('next/link', () => ({
  default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...p }, children),
}));
vi.mock('../PermissionSetDetail', async (importActual) => ({
  ...(await importActual<typeof import('../PermissionSetDetail')>()),
  PermissionSetDetail: ({ set, onDelete }: { set: { label: string }; onDelete: () => void }) => (
    <button type="button" onClick={onDelete}>
      Eliminar desde detalle {set.label}
    </button>
  ),
}));

import { PermissionSetsPage } from '../PermissionSetsPage';

let calls: Calls;
let deleteAnswer: () => Response;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(people: Record<string, number>, groups: { key: string; label: string; sets: string[] }[] = []) {
  deleteAnswer = () => new Response(null, { status: 204 });
  calls = stubApi({
    people,
    groups,
    override: (_url, init) => (init?.method === 'DELETE' ? deleteAnswer() : undefined),
  });
  window.confirm = () => {
    throw new Error('window.confirm must not be used');
  };
  render(
    <ToastProvider>
      <PermissionSetsPage initialSets={[admins, sellers]} />
    </ToastProvider>,
  );
}
function openDelete(label: string) {
  fireEvent.click(screen.getByRole('button', { name: `Acciones de «${label}»` }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Eliminar' }));
}
const deletes = () => calls.filter((c) => c.method === 'DELETE');
const confirmBtn = () => screen.getByRole('button', { name: 'Eliminar conjunto' }) as HTMLButtonElement;

describe('delete dialog', () => {
  it('with people and groups lists the consequences and requires typing the name', async () => {
    setup({ administrators: 2 }, [{ key: 'equipo', label: 'Equipo', sets: ['administrators'] }]);
    openDelete('Administradores');
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    await within(dialog).findByText(/2 personas pierden/);
    expect(within(dialog).getByText(/«Equipo»/)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Clonalo primero' })).toBeTruthy();
    expect(confirmBtn().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Para confirmar, escribí «Administradores»'), {
      target: { value: 'Administrador' },
    });
    expect(confirmBtn().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Para confirmar, escribí «Administradores»'), {
      target: { value: 'Administradores' },
    });
    expect(confirmBtn().disabled).toBe(false);
    expect(deletes()).toHaveLength(0);
    fireEvent.click(confirmBtn());
    await screen.findByText('Eliminaste «Administradores»');
    expect(deletes().map((d) => d.url)).toEqual(['/api/setup/permission-sets/administrators']);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Administradores', { selector: 'button' })).toBeNull();
  });

  it('«Clonalo primero» swaps the dialog for the clone modal', async () => {
    setup({ administrators: 1 });
    openDelete('Administradores');
    fireEvent.click(await screen.findByRole('button', { name: 'Clonalo primero' }));
    expect((screen.getByLabelText('Nombre') as HTMLInputElement).value).toBe('Copia de Administradores');
    expect(screen.queryByRole('button', { name: 'Eliminar conjunto' })).toBeNull();
  });

  it('without people it is a simple confirm, no typing', async () => {
    setup({ vendedores: 0 });
    openDelete('Vendedores');
    await screen.findByText(/nadie pierde permisos/);
    expect(screen.queryByLabelText(/Para confirmar/)).toBeNull();
    expect(confirmBtn().disabled).toBe(false);
    fireEvent.click(confirmBtn());
    await screen.findByText('Eliminaste «Vendedores»');
    expect(deletes()).toHaveLength(1);
  });

  it('LAST_SETUP_MANAGER shows a blocked dialog and keeps the set', async () => {
    setup({ vendedores: 0 });
    deleteAnswer = () => json({ code: 'LAST_SETUP_MANAGER', message: 'last' }, 409);
    openDelete('Vendedores');
    await screen.findByText(/nadie pierde permisos/);
    fireEvent.click(confirmBtn());
    await screen.findByText('No se puede eliminar «Vendedores»');
    expect(screen.getByText(/setup:manage/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Eliminar conjunto' })).toBeNull();
    fireEvent.click(within(screen.getByTestId('modal-shell-footer')).getByRole('button', { name: 'Cerrar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Vendedores' })).toBeTruthy();
  });

  it('another failure toasts with «Reintentar» which deletes again', async () => {
    setup({ vendedores: 0 });
    deleteAnswer = () => json({ message: 'Servicio caído' }, 500);
    openDelete('Vendedores');
    await screen.findByText(/nadie pierde permisos/);
    fireEvent.click(confirmBtn());
    await screen.findByText('Ocurrió un error en el servidor. Intentá de nuevo.');
    deleteAnswer = () => new Response(null, { status: 204 });
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await screen.findByText('Eliminaste «Vendedores»');
    expect(deletes()).toHaveLength(2);
  });

  it('can be started from the detail header and goes back to the list', async () => {
    setup({ vendedores: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Vendedores' }));
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar desde detalle Vendedores' }));
    await screen.findByText(/nadie pierde permisos/);
    fireEvent.click(confirmBtn());
    await screen.findByText('Eliminaste «Vendedores»');
    await waitFor(() => expect(screen.getByRole('table')).toBeTruthy());
  });
});
