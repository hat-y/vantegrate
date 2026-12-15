// @vitest-environment jsdom
// T4 / S8: the permission-set list searches, filters, sorts and opens a row menu.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@/core/components/ui/Toast';
import { admins, auditors, sellers, stubApi } from '../permission-sets/__tests__/harness';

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

beforeEach(() => {
  stubApi({
    people: { administrators: 2, vendedores: 0, auditoria: 1 },
    groups: [{ key: 'equipo', label: 'Equipo comercial', sets: ['vendedores'] }],
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPage() {
  render(
    <ToastProvider>
      <PermissionSetsPage initialSets={[admins, sellers, auditors]} />
    </ToastProvider>,
  );
}
const rowNames = () =>
  within(screen.getByRole('table'))
    .getAllByRole('rowheader')
    .map((c) => c.querySelector('button')?.textContent);
const waitCounts = () => waitFor(() => expect(screen.getByText('Equipo comercial')).toBeTruthy());

describe('permission-set list', () => {
  it('S13/S16: no API name in the rows, one-line headers, name left-aligned with its full text', () => {
    renderPage();
    const table = screen.getByRole('table');
    expect(table.textContent).not.toMatch(/administrators|vendedores|auditoria/);
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Nombre',
      'Para qué sirve',
      'Apps',
      'Personas',
      'Grupos',
      'Acciones',
    ]);
    const open = within(table).getByRole('button', { name: 'Administradores' });
    expect(open.getAttribute('title')).toBe('Administradores');
    expect(open.className).toContain('text-left');
  });

  it('shows «N de M conjuntos» and every row', () => {
    renderPage();
    expect(screen.getByRole('status').textContent).toBe('3 de 3 conjuntos');
    expect(rowNames()).toEqual(['Administradores', 'Auditoría de facturas', 'Vendedores']);
  });

  it('searches over label and description (the API name is not shown, so it is not searched)', () => {
    renderPage();
    const q = screen.getByLabelText('Buscar');
    fireEvent.change(q, { target: { value: 'vendedor' } });
    expect(rowNames()).toEqual(['Vendedores']);
    fireEvent.change(q, { target: { value: 'administrators' } });
    expect(screen.queryByRole('table')).toBeNull();
    fireEvent.change(q, { target: { value: 'administra' } });
    expect(rowNames()).toEqual(['Administradores']);
    fireEvent.change(q, { target: { value: 'solo lectura' } });
    expect(rowNames()).toEqual(['Auditoría de facturas']);
    expect(screen.getByRole('status').textContent).toBe('1 de 3 conjuntos');
  });

  it('filters by app derived from the real grants', () => {
    renderPage();
    fireEvent.change(screen.getByLabelText('App'), { target: { value: 'Arconte' } });
    expect(rowNames()).toEqual(['Auditoría de facturas']);
    fireEvent.change(screen.getByLabelText('App'), { target: { value: 'VantiOS' } });
    expect(rowNames()).toEqual(['Administradores']);
    fireEvent.change(screen.getByLabelText('App'), { target: { value: 'Sellium' } });
    expect(rowNames()).toEqual(['Administradores', 'Vendedores']);
  });

  it('shows people and groups from the API and filters con/sin personas', async () => {
    renderPage();
    await waitCounts();
    fireEvent.change(screen.getByLabelText('Personas'), { target: { value: 'sin' } });
    expect(rowNames()).toEqual(['Vendedores']);
    fireEvent.change(screen.getByLabelText('Personas'), { target: { value: 'con' } });
    expect(rowNames()).toEqual(['Administradores', 'Auditoría de facturas']);
  });

  it('does not offer a Tipo filter because the list has no muting sets', () => {
    renderPage();
    expect(screen.queryByLabelText('Tipo')).toBeNull();
  });

  it('sorts by name and by people', async () => {
    renderPage();
    await waitCounts();
    fireEvent.change(screen.getByLabelText('Ordenar por'), { target: { value: 'nz' } });
    expect(rowNames()).toEqual(['Vendedores', 'Auditoría de facturas', 'Administradores']);
    fireEvent.change(screen.getByLabelText('Ordenar por'), { target: { value: 'pm' } });
    expect(rowNames()).toEqual(['Administradores', 'Auditoría de facturas', 'Vendedores']);
    fireEvent.change(screen.getByLabelText('Ordenar por'), { target: { value: 'pl' } });
    expect(rowNames()).toEqual(['Vendedores', 'Auditoría de facturas', 'Administradores']);
  });

  it('shows an empty state with «Limpiar filtros» that restores the list', () => {
    renderPage();
    fireEvent.change(screen.getByLabelText('Buscar'), { target: { value: 'zzz' } });
    expect(screen.getByText('No hay conjuntos con ese filtro')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('0 de 3 conjuntos');
    fireEvent.click(screen.getAllByRole('button', { name: 'Limpiar filtros' })[0]);
    expect(rowNames()).toHaveLength(3);
    expect((screen.getByLabelText('Buscar') as HTMLInputElement).value).toBe('');
  });

  it('row menu offers Abrir, Clonar and Eliminar; Abrir opens the set', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Acciones de «Vendedores»' }));
    const items = screen.getAllByRole('menuitem').map((i) => i.textContent);
    expect(items).toEqual(['Abrir', 'Clonar', 'Eliminar']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Abrir' }));
    expect(screen.getByText('detalle Vendedores')).toBeTruthy();
  });

  it('row menu Clonar opens the clone modal and «Nuevo conjunto» opens it without source', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Acciones de «Vendedores»' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Clonar' }));
    expect((screen.getByLabelText('Nombre') as HTMLInputElement).value).toBe('Copia de Vendedores');
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo conjunto' }));
    expect((screen.getByLabelText('Nombre') as HTMLInputElement).value).toBe('');
  });
});
