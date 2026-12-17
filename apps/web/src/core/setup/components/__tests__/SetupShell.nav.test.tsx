// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

const nav = vi.hoisted(() => ({ push: vi.fn(), pathname: '/setup' }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push }),
  usePathname: () => nav.pathname,
}));

import { SetupShell } from '../SetupShell';
import { SetupHome } from '../SetupHome';
import { setupSectionsFor } from '../../sections';

const GRANT = 'tool.vantios-models:execute';

function mount(
  modules: string[] = [],
  permissions: string[] = [],
  page: React.ReactNode = <p>Página</p>,
) {
  return render(<SetupShell sections={setupSectionsFor(modules, permissions)}>{page}</SetupShell>);
}
const sidebarSearch = () =>
  screen.getByRole('textbox', { name: 'Buscar en Configuración' }) as HTMLInputElement;

beforeEach(() => {
  localStorage.clear();
  nav.push.mockClear();
  nav.pathname = '/setup';
});
afterEach(cleanup);

describe('Setup sidebar', () => {
  it('has no extra «Configuración» link above the search', () => {
    mount([], [], null);
    const aside = screen.getByRole('complementary');
    expect(within(aside).queryByRole('link', { name: 'Configuración' })).toBeNull();
    expect(within(aside).queryByText('Búsqueda rápida')).toBeNull();
  });

  it('groups core sections cleanly and nests licensed apps under Aplicaciones', () => {
    mount(['arconte', 'vantios'], [GRANT]);
    fireEvent.click(screen.getByRole('button', { name: 'Aplicaciones' }));
    const names = screen.getAllByRole('navigation').map((n) => n.getAttribute('aria-label'));
    expect(names).toEqual([
      'Personas y acceso',
      'Empresa',
      'Apps y menú',
      'Sellium',
      'Arconte',
      'VantiOS',
    ]);
    expect(screen.queryByText('Administración')).toBeNull();
    expect(screen.queryByText('Agentes')).toBeNull();
    const personas = within(screen.getByRole('navigation', { name: 'Personas y acceso' }));
    expect(
      personas.getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')]),
    ).toEqual([
      ['Usuarios', '/setup/administracion/users'],
      ['Conjuntos de permisos', '/setup/administracion/permission-sets'],
      ['Grupos de conjuntos', '/setup/administracion/permission-set-groups'],
    ]);
  });

  it('hides Arconte and VantiOS without licence and never lists VantiOS Modelos', () => {
    mount([]);
    fireEvent.click(screen.getByRole('button', { name: 'Aplicaciones' }));
    expect(screen.queryByRole('navigation', { name: 'Arconte' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'VantiOS' })).toBeNull();
    cleanup();
    localStorage.clear();
    mount(['vantios'], []);
    fireEvent.click(screen.getByRole('button', { name: 'Aplicaciones' }));
    fireEvent.click(screen.getByRole('button', { name: 'VantiOS' }));
    const v = within(screen.getByRole('navigation', { name: 'VantiOS' }));
    expect(v.queryByRole('link', { name: 'Modelos' })).toBeNull();
    expect(v.getByRole('link', { name: 'General' })).toBeTruthy();
  });

  it('does not list Modelos even with its grant, and marks the open page', () => {
    nav.pathname = '/setup/administracion/vantios-consumo';
    mount(['vantios'], [GRANT]);
    const v = within(screen.getByRole('navigation', { name: 'VantiOS' }));
    expect(v.queryByRole('link', { name: 'Modelos' })).toBeNull();
    expect(v.getByRole('link', { name: 'Consumo y topes' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(v.getByRole('link', { name: 'General' }).getAttribute('aria-current')).toBeNull();
  });

  it('lists the three stubs as Próximamente rows that are not links', () => {
    mount([]);
    fireEvent.click(screen.getByRole('button', { name: 'Aplicaciones' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sellium' }));
    const sellium = within(screen.getByRole('navigation', { name: 'Sellium' }));
    for (const label of ['Modelos de lenguaje', 'Plantillas de prompt', 'Herramientas']) {
      expect(sellium.queryByRole('link', { name: label })).toBeNull();
      expect(sellium.getByText(label).closest('[aria-disabled="true"]')).toBeTruthy();
    }
    expect(sellium.getAllByText('Próximamente')).toHaveLength(3);
  });

  it('opens and closes the responsive Setup Drawer for compact screens and laptop with VantiOS', () => {
    nav.pathname = '/setup/arconte/alertas';
    mount(['arconte']);
    const trigger = screen.getByRole('button', { name: 'Configuración' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const dialog = screen.getByRole('dialog', { name: 'Navegación de Configuración' });
    expect(within(dialog).getByRole('link', { name: 'Alertas' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Navegación de Configuración' })).toBeNull();
  });

  it('shows the search on the page and finds items by label and description', () => {
    nav.pathname = '/setup/administracion/moneda';
    mount([], [], <h1>Moneda</h1>);
    fireEvent.change(sidebarSearch(), { target: { value: 'conversaciones' } });
    const links = screen
      .getAllByRole('link')
      .filter((a) => a.getAttribute('href')?.startsWith('/setup/'));
    expect(links.map((a) => a.textContent)).toEqual(['Carpetas y reglas']);
    fireEvent.change(sidebarSearch(), { target: { value: 'invitar' } });
    expect(screen.getByRole('link', { name: 'Usuarios' })).toBeTruthy();
  });

  it('never finds a Próximamente item and shows the empty state', () => {
    mount([]);
    fireEvent.change(sidebarSearch(), { target: { value: 'herramientas' } });
    expect(screen.queryByText('Próximamente')).toBeNull();
    expect(screen.getByText(/No hay elementos que coincidan con «herramientas»/)).toBeTruthy();
    fireEvent.keyDown(sidebarSearch(), { key: 'Enter' });
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('opens the first real result with Enter', () => {
    mount([]);
    fireEvent.change(sidebarSearch(), { target: { value: 'sellium' } });
    fireEvent.keyDown(sidebarSearch(), { key: 'Enter' });
    expect(nav.push).toHaveBeenCalledWith('/setup/administracion/carpetas');
  });

  it('focuses the search with the / shortcut', () => {
    mount([]);
    fireEvent.keyDown(document.body, { key: '/' });
    expect(document.activeElement).toBe(sidebarSearch());
  });
});

describe('Setup home', () => {
  function home(modules: string[] = [], permissions: string[] = []) {
    return mount(
      modules,
      permissions,
      <SetupHome sections={setupSectionsFor(modules, permissions)} />,
    );
  }
  it('shows the frequent tasks and the grouped blocks, with apps inside Aplicaciones', () => {
    home();
    expect(screen.getByRole('heading', { level: 1, name: 'Configuración' })).toBeTruthy();
    expect(screen.getAllByRole('textbox', { name: 'Buscar en Configuración' })).toHaveLength(1);
    expect(screen.getByRole('link', { name: /Invitar a una persona/ }).getAttribute('href')).toBe(
      '/setup/administracion/users',
    );
    expect(screen.getByRole('region', { name: 'Personas y acceso' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Aplicaciones' })).toBeTruthy();
    expect(
      screen.getByText(/Las conversaciones nuevas se acomodan solas según estas reglas/),
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Arconte' })).toBeNull();
  });

  it('does not say that the menu tabs define the tabs of the permission sets', () => {
    home();
    expect(document.body.textContent).not.toContain('pestañas existen');
    expect(screen.queryByText(/Catálogo de permisos/)).toBeNull();
  });

  it('shows the sidebar search results on the home and opens the first real one with Enter', () => {
    home();
    fireEvent.change(sidebarSearch(), { target: { value: 'moneda' } });
    const results = within(screen.getByRole('region', { name: 'Resultados' }));
    expect(results.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([
      '/setup/administracion/moneda',
    ]);
    fireEvent.keyDown(sidebarSearch(), { key: 'Enter' });
    expect(nav.push).toHaveBeenCalledWith('/setup/administracion/moneda');
  });

  it('does not offer Próximamente items as results', () => {
    home();
    fireEvent.change(sidebarSearch(), { target: { value: 'plantillas' } });
    expect(screen.queryByRole('region', { name: 'Resultados' })).toBeNull();
  });
});
