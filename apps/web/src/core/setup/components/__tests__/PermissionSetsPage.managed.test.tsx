// @vitest-environment jsdom
// Sets managed from the repository are marked in the list (tenant-permissions-sync S3).
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { renderWithQuery as render } from '@/core/lib/query/testUtils';
import { ToastProvider } from '@/core/components/ui/Toast';
import { admins, sellers, stubApi } from '../permission-sets/__tests__/harness';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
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
  stubApi({});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const rowOf = (label: string) =>
  screen.getByRole('button', { name: label }).closest('tr') as HTMLElement;

describe('permission-set list with managed sets', () => {
  it('badges only the managed sets and keeps deletion out of their menu', () => {
    render(
      <ToastProvider>
        <PermissionSetsPage initialSets={[{ ...admins, managedByRepo: true }, sellers]} />
      </ToastProvider>,
    );
    expect(within(rowOf('Administradores')).getByText('Del sistema')).toBeTruthy();
    expect(within(rowOf('Vendedores')).queryByText('Del sistema')).toBeNull();

    fireEvent.click(within(rowOf('Administradores')).getByRole('button', { name: /^Acciones de/ }));
    const managedMenu = screen.getByRole('menu');
    expect(managedMenu.querySelector('[role="menuitem"]:disabled')?.textContent).toContain('Eliminar');
    expect(within(managedMenu).getByRole('menuitem', { name: 'Clonar' }).matches(':disabled')).toBe(false);
    fireEvent.keyDown(document, { key: 'Escape' });

    fireEvent.click(within(rowOf('Vendedores')).getByRole('button', { name: /^Acciones de/ }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Eliminar' }).matches(':disabled')).toBe(false);
  });
});
