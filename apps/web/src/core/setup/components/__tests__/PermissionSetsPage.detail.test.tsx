// @vitest-environment jsdom
// T5: the page hands the whole detail (crumbs, h1, Clonar / Eliminar) to the set editor and keeps the
// shared clone modal and delete dialog; the crumb back to the list returns to the list.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ToastProvider } from '@/core/components/ui/Toast';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { admins, json, sellers, stubApi } from '../permission-sets/__tests__/harness';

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

import { PermissionSetsPage } from '../PermissionSetsPage';

beforeEach(() => {
  nav.params = new URLSearchParams('key=vendedores');
  stubApi({
    people: { vendedores: 0 },
    override: (url) => {
      if (url === '/api/setup/object-catalog') return json({ objects: [], fields: [] });
      if (url === '/api/setup/tab-catalog') return json({ tabs: [] });
      if (url === '/api/setup/vantios/actions') return json({ message: 'no' }, 403);
      return undefined;
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const tree = () => (
  <QueryTestWrapper>
    <ToastProvider>
      <PermissionSetsPage initialSets={[admins, sellers]} initialKey="vendedores" />
    </ToastProvider>
  </QueryTestWrapper>
);

describe('permission set page', () => {
  it('shows the set editor with one h1 and a way back to the list', () => {
    render(tree());
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Vendedores']);
    const crumbs = within(screen.getByRole('navigation', { name: 'Migas' }));
    expect(crumbs.getByRole('link', { name: 'Conjuntos de permisos' }).getAttribute('href')).toBe(
      '/setup/administracion/permission-sets',
    );
    expect(document.querySelector('a[href="/setup/administracion"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Volver al listado' })).toBeNull();
  });

  it('opens the shared clone modal and delete dialog from the header', async () => {
    render(tree());
    fireEvent.click(screen.getByRole('button', { name: 'Clonar' }));
    const clone = await screen.findByRole('dialog');
    expect(within(clone).getByRole('button', { name: 'Clonar' })).toBeTruthy();
    fireEvent.click(within(clone).getByRole('button', { name: 'Cancelar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('goes back to the list when the URL loses the key, and its way back names the area', () => {
    const { rerender } = render(tree());
    nav.params = new URLSearchParams();
    rerender(tree());
    expect(screen.getByRole('heading', { level: 1, name: 'Conjuntos de permisos' })).toBeTruthy();
    expect(screen.getByRole('table')).toBeTruthy();
    const crumbs = within(screen.getByRole('navigation', { name: 'Migas' }));
    expect(crumbs.getByRole('link', { name: 'Personas y acceso' }).getAttribute('href')).toBe('/setup#personas');
    expect(document.querySelector('a[href="/setup/administracion"]')).toBeNull();
  });
});
