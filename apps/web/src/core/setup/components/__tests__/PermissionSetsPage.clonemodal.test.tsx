// @vitest-environment jsdom
// T4 / S8: Clonar / Nuevo conjunto modal.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithQuery as render } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { admins, json, stubApi, type Calls } from '../permission-sets/__tests__/harness';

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
  PermissionSetDetail: ({ set }: { set: { label: string } }) => <h2>detalle {set.label}</h2>,
}));

import { PermissionSetsPage } from '../PermissionSetsPage';

let calls: Calls;
let createStatus: Response | null;
beforeEach(() => {
  createStatus = null;
  calls = stubApi({
    people: {},
    override: (url, init) => {
      if (url === '/api/setup/permission-sets' && init?.method === 'POST') {
        if (createStatus) return createStatus;
        const b = JSON.parse(String(init.body)) as Record<string, unknown>;
        return json({ ...admins, ...b, id: 'new-id' }, 201);
      }
      return undefined;
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const posts = () => calls.filter((c) => c.method === 'POST' && c.url === '/api/setup/permission-sets');
function openClone() {
  render(
    <ToastProvider>
      <PermissionSetsPage initialSets={[admins]} />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Acciones de «Administradores»' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Clonar' }));
}
const field = (n: string) => screen.getByLabelText(n) as HTMLInputElement;

describe('clone modal', () => {
  it('prefills name, derived API name and description, and says what is copied', () => {
    openClone();
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(field('Nombre').value).toBe('Copia de Administradores');
    expect(field('Nombre interno').value).toBe('copia_de_administradores');
    expect(field('Descripción').value).toBe('Gestionan todo el Setup');
    expect(dialog.textContent).toContain('Se copia la descripción y todos los permisos del conjunto.');
    expect(dialog.textContent).toContain('No se copia a las personas ni los grupos');
  });

  it('keeps deriving the API name from the name until the user edits it', () => {
    openClone();
    fireEvent.change(field('Nombre'), { target: { value: 'Supervisión de ventas' } });
    expect(field('Nombre interno').value).toBe('supervision_de_ventas');
    fireEvent.change(field('Nombre interno'), { target: { value: 'mi_clave' } });
    fireEvent.change(field('Nombre'), { target: { value: 'Otro nombre' } });
    expect(field('Nombre interno').value).toBe('mi_clave');
  });

  it('rejects an invalid API name in Spanish, without calling the backend', () => {
    openClone();
    fireEvent.change(field('Nombre interno'), { target: { value: '1Mal Nombre' } });
    expect(screen.getByRole('alert').textContent).toBe(
      'Usá minúsculas, números, _ o -; empezá con una letra y no pases de 63 caracteres.',
    );
    expect((screen.getByRole('button', { name: 'Clonar' }) as HTMLButtonElement).disabled).toBe(true);
    expect(posts()).toHaveLength(0);
  });

  it('shows 409 DUPLICATE_PERMISSION_SET on the API name field and keeps the modal', async () => {
    createStatus = json({ code: 'DUPLICATE_PERMISSION_SET', message: 'dup' }, 409);
    openClone();
    fireEvent.click(screen.getByRole('button', { name: 'Clonar' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('Ya existe un conjunto con ese nombre interno. Probá con otro.'),
    );
    expect(field('Nombre interno').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('sends the grants and description, toasts «Clonaste «X»» and opens the copy', async () => {
    openClone();
    fireEvent.click(screen.getByRole('button', { name: 'Clonar' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({
      key: 'copia_de_administradores',
      label: 'Copia de Administradores',
      description: 'Gestionan todo el Setup',
      grants: admins.grants,
    });
    await screen.findByText('Clonaste «Administradores»');
    expect(screen.getByText('detalle Copia de Administradores')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Nuevo conjunto creates with no grants and toasts «Creaste «X»»', async () => {
    render(
      <ToastProvider>
        <PermissionSetsPage initialSets={[admins]} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo conjunto' }));
    expect(screen.getByRole('dialog').textContent).not.toContain('Se copia');
    fireEvent.change(field('Nombre'), { target: { value: 'Supervisor de ventas' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear conjunto' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toMatchObject({ key: 'supervisor_de_ventas', grants: [] });
    await screen.findByText('Creaste «Supervisor de ventas»');
  });

  it('an unexpected failure toasts with «Reintentar» and the retry creates the copy', async () => {
    createStatus = json({ message: 'Servicio caído' }, 500);
    openClone();
    fireEvent.click(screen.getByRole('button', { name: 'Clonar' }));
    await screen.findByText('Ocurrió un error en el servidor. Intentá de nuevo.');
    createStatus = null;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    await screen.findByText('Clonaste «Administradores»');
  });
});
