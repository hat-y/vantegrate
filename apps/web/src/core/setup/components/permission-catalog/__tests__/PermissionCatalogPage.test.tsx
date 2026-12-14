// @vitest-environment jsdom
// «Catálogo de permisos» (T6 · S4, S10): every permission as a phrase, grouped by app and object,
// one column per set, filters, «Mostrar solo diferencias» and «¿Quién puede…?». Read-only. Only HTTP
// is mocked; everything is read from the rendered page.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...p }, children),
}));

import { PermissionCatalogPage } from '../PermissionCatalogPage';

const AT = '2026-01-01T00:00:00.000Z';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const admin = {
  id: 's1',
  key: 'admin',
  label: 'Administrador',
  description: null,
  grants: ['orders:read', 'orders:delete', 'customers:read', 'chat:read', 'chat:send', 'tab.sellium.orders:available'],
  createdAt: AT,
  updatedAt: AT,
};
const ventas = {
  id: 's2',
  key: 'ventas',
  label: 'Ventas',
  description: null,
  grants: ['orders:read', 'customers:read', 'chat:read', 'tab.sellium.orders:visible'],
  createdAt: AT,
  updatedAt: AT,
};
const equipo = {
  id: 'g1',
  key: 'equipo',
  label: 'Equipo de ventas',
  description: null,
  componentSets: [{ id: 's1', key: 'admin', label: 'Administrador' }],
  mutingSetKey: 'equipo-muting',
  createdAt: AT,
  updatedAt: AT,
};
const soporte = {
  id: 'g2',
  key: 'soporte',
  label: 'Soporte',
  description: null,
  componentSets: [{ id: 's2', key: 'ventas', label: 'Ventas' }],
  mutingSetKey: null,
  createdAt: AT,
  updatedAt: AT,
};
const muting = {
  id: 'm1',
  key: 'equipo-muting',
  label: 'Sin borrado de pedidos',
  permissionSetGroupId: 'g1',
  permissionSetGroupKey: 'equipo',
  mutes: ['orders:delete'],
  createdAt: AT,
  updatedAt: AT,
};
const catalog = {
  objects: [
    { resource: 'orders', label: 'Pedidos', apiName: 'Order', isSystem: true },
    { resource: 'customers', label: 'Clientes', apiName: 'Customer', isSystem: true },
  ],
  fields: [],
};
const tabs = {
  tabs: [
    { appName: 'sellium', appLabel: 'Sellium', tabSlug: 'orders', tabLabel: 'Pedidos', tabId: 't1', permApp: 'sellium', permTab: 'orders' },
  ],
};

let calls: string[];
let assignmentsFail: boolean;

beforeEach(() => {
  calls = [];
  assignmentsFail = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url === '/api/setup/permission-sets') return json([admin, ventas]);
      if (url === '/api/setup/permission-set-groups') return json({ groups: [equipo, soporte] });
      if (url === '/api/setup/muting-permission-sets/equipo-muting') return json(muting);
      if (url === '/api/setup/object-catalog') return json(catalog);
      if (url === '/api/setup/tab-catalog') return json(tabs);
      if (url === '/api/setup/vantios/actions') return json({ message: 'no' }, 403);
      if (url === '/api/setup/permission-sets/admin/assignments') {
        if (assignmentsFail) return json({ message: 'sin red' }, 500);
        return json({ assignments: [{ userId: 'u1', email: 'a@x.test', displayName: 'A', grantedAt: AT }, { userId: 'u2', email: 'b@x.test', displayName: 'B', grantedAt: AT }] });
      }
      if (url === '/api/setup/permission-sets/ventas/assignments') {
        if (assignmentsFail) return json({ message: 'sin red' }, 500);
        return json({ assignments: [{ userId: 'u3', email: 'c@x.test', displayName: 'C', grantedAt: AT }] });
      }
      return json({ message: `unexpected ${url}` }, 500);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderCatalog() {
  render(
    <QueryTestWrapper>
      <PermissionCatalogPage />
    </QueryTestWrapper>,
  );
  await screen.findByRole('button', { name: 'Eliminar pedidos' });
}
const rowOf = (phrase: string) => screen.getByRole('row', { name: new RegExp(phrase) });
const phrases = () => screen.getAllByRole('button', { name: /./ }).map((b) => b.textContent).filter((t) => t && !/^(Mostrar|Limpiar)/.test(t));

describe('catálogo de permisos', () => {
  it('has the Setup header and crumbs, one column per set, and is read-only', async () => {
    await renderCatalog();
    expect(screen.getByRole('navigation', { name: 'Migas' }).textContent).toBe('Configuración/Personas y acceso/Catálogo de permisos');
    expect(screen.getByRole('heading', { level: 1, name: 'Catálogo de permisos' })).toBeTruthy();
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Permiso', 'Administrador', 'Ventas']);
    // Nothing is written from this page.
    expect(calls.filter((c) => !c.startsWith('GET'))).toEqual([]);
    expect(screen.queryByRole('button', { name: /Guardar|Quitar|Agregar/ })).toBeNull();
  });

  it('groups the permissions by app and object, written as phrases', async () => {
    await renderCatalog();
    const heads = screen.getAllByRole('rowheader').map((h) => h.textContent);
    expect(heads).toEqual(expect.arrayContaining(['Datos · Pedidos', 'Datos · Clientes', 'Sellium · Pedidos', 'Sellium · Consola']));
    expect(heads.indexOf('Datos · Pedidos')).toBeLessThan(heads.indexOf('Sellium · Consola'));
    for (const phrase of ['Ver pedidos', 'Eliminar pedidos', 'Ver pedidos de todos', 'Ver clientes', 'Enviar en Sellium · Consola', 'Abrir Pedidos (Sellium)']) {
      expect(screen.getByRole('button', { name: phrase })).toBeTruthy();
    }
    expect(document.body.textContent).not.toContain('orders:delete');
  });

  it('shows no grant keys as text or tooltips (S13)', async () => {
    await renderCatalog();
    const titles = [...document.querySelectorAll('[title]')].map((n) => n.getAttribute('title') ?? '');
    expect(titles.filter((t) => /[a-z_.]+:[a-z_]+/.test(t))).toEqual([]);
  });

  it('marks the sensitive permissions', async () => {
    await renderCatalog();
    expect(within(rowOf('Eliminar pedidos')).getByText('sensible')).toBeTruthy();
    expect(within(rowOf('^Ver pedidos Administrador')).queryByText('sensible')).toBeNull();
  });

  it('shows ✓ or — for each set, readable by screen readers', async () => {
    await renderCatalog();
    const del = rowOf('Eliminar pedidos');
    expect(del.textContent).toContain('Administrador: sí');
    expect(del.textContent).toContain('Ventas: no');
    const read = rowOf('^Ver pedidos Administrador');
    expect(read.textContent).toContain('Administrador: sí');
    expect(read.textContent).toContain('Ventas: sí');
    // «Ver en el menú» implies «Abrir» in the tab grants, as the set editor reads them.
    expect(rowOf('Abrir Pedidos').textContent).toContain('Ventas: sí');
  });

  it('filters by app', async () => {
    await renderCatalog();
    const select = screen.getByLabelText('Filtrar por app') as HTMLSelectElement;
    expect([...select.options].map((o) => o.text)).toEqual(['Todas las apps', 'Datos', 'Sellium', 'Vantegrate']);
    fireEvent.change(select, { target: { value: 'Sellium' } });
    expect(screen.queryByRole('button', { name: 'Eliminar pedidos' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Enviar en Sellium · Consola' })).toBeTruthy();
  });

  it('searches by phrase and says when nothing matches', async () => {
    await renderCatalog();
    fireEvent.change(screen.getByLabelText('Buscar un permiso'), { target: { value: 'eliminar' } });
    expect(phrases()).toEqual(['Eliminar clientes', 'Eliminar pedidos']);
    fireEvent.change(screen.getByLabelText('Buscar un permiso'), { target: { value: 'zzzz' } });
    expect(screen.getByText('No hay permisos con ese filtro')).toBeTruthy();
  });

  it('«Mostrar solo diferencias» keeps only the permissions the sets do not agree on', async () => {
    await renderCatalog();
    expect(screen.getByRole('button', { name: 'Ver clientes' })).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Mostrar solo diferencias'));
    expect(screen.queryByRole('button', { name: 'Ver clientes' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ver pedidos' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Eliminar pedidos' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Enviar en Sellium · Consola' })).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Mostrar solo diferencias'));
    expect(screen.getByRole('button', { name: 'Ver clientes' })).toBeTruthy();
  });
});

describe('«¿Quién puede…?»', () => {
  const who = () => screen.getByRole('complementary', { name: 'Quién puede' });

  it('asks to pick a permission first', async () => {
    await renderCatalog();
    expect(within(who()).getByText('Tocá un permiso para ver quién lo tiene.')).toBeTruthy();
  });

  it('lists the sets that give it with their direct people, and the groups minus their exceptions', async () => {
    await renderCatalog();
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar pedidos' }));
    expect(within(who()).getByRole('heading', { name: '¿Quién puede eliminar pedidos?' })).toBeTruthy();
    const sets = within(who()).getByRole('list', { name: 'Conjuntos que lo dan' });
    expect(within(sets).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Administrador2 personas directas']);
    // The group includes Administrador but its exception takes the permission away: it is not a
    // holder, and the exception is named.
    expect(within(who()).queryByRole('list', { name: 'Grupos que lo dan' })).toBeNull();
    expect(within(who()).getByText(/Equipo de ventas/).textContent).toContain('por la excepción «Sin borrado de pedidos»');
  });

  it('lists the groups that do give it, without inventing a count for them', async () => {
    await renderCatalog();
    fireEvent.click(screen.getByRole('button', { name: 'Ver pedidos' }));
    const groups = within(who()).getByRole('list', { name: 'Grupos que lo dan' });
    expect(within(groups).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Equipo de ventas', 'Soporte']);
    const sets = within(who()).getByRole('list', { name: 'Conjuntos que lo dan' });
    expect(within(sets).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Administrador2 personas directas',
      'Ventas1 persona directa',
    ]);
    expect(who().textContent).not.toMatch(/en total/);
  });

  it('without a count for a set whose people could not be read (never a made-up 0)', async () => {
    assignmentsFail = true;
    await renderCatalog();
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar pedidos' }));
    const sets = within(who()).getByRole('list', { name: 'Conjuntos que lo dan' });
    expect(within(sets).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Administrador']);
  });

  it('says so when nobody has the permission', async () => {
    await renderCatalog();
    fireEvent.click(screen.getByRole('button', { name: 'Ver pedidos de todos' }));
    expect(within(who()).getByText('Ningún conjunto ni grupo lo da todavía.')).toBeTruthy();
  });

  it('marks the selected row and links to the sets', async () => {
    await renderCatalog();
    const button = screen.getByRole('button', { name: 'Eliminar pedidos' });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('true'));
    expect(within(who()).getByRole('link', { name: 'Administrador' }).getAttribute('href')).toBe(
      '/setup/administracion/permission-sets?key=admin',
    );
  });
});
