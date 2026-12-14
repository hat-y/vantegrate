// @vitest-environment jsdom
// T10 / S12: the sidebar groups are large collapsible headers; the group of the open page starts
// open, the state is remembered, and searching shows the matches whatever is collapsed.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

const nav = vi.hoisted(() => ({ pathname: '/setup' }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => nav.pathname,
}));

import { SetupShell } from '../SetupShell';
import { setupSectionsFor } from '../../sections';

const mount = (modules: string[] = []) =>
  render(
    <SetupShell sections={setupSectionsFor(modules, [])}>
      <p>Página</p>
    </SetupShell>,
  );
const header = (name: string) => screen.getByRole('button', { name });
const expanded = (name: string) => header(name).getAttribute('aria-expanded');
const search = () => screen.getByRole('textbox', { name: 'Buscar en Configuración' }) as HTMLInputElement;

beforeEach(() => {
  localStorage.clear();
  nav.pathname = '/setup';
});
afterEach(cleanup);

describe('Setup sidebar groups', () => {
  it('renders every group as a full-width header button with aria-expanded and a generous hit area', () => {
    mount(['arconte', 'vantios']);
    for (const g of ['Personas y acceso', 'Empresa', 'Apps y menú', 'Sellium', 'Arconte', 'VantiOS']) {
      const b = header(g);
      expect(b.hasAttribute('aria-expanded')).toBe(true);
      expect(b.className).toContain('w-full');
      expect(b.className).toContain('min-h-10');
      expect(b.className).toContain('font-semibold');
    }
  });

  it('opens only the group of the current page by default', () => {
    nav.pathname = '/setup/administracion/moneda';
    mount();
    expect(expanded('Empresa')).toBe('true');
    expect(expanded('Personas y acceso')).toBe('false');
    expect(expanded('Sellium')).toBe('false');
    expect(screen.getByRole('link', { name: 'Moneda' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Usuarios' })).toBeNull();
  });

  it('opens the first group when no page of a group is open (the Setup home)', () => {
    mount();
    expect(expanded('Personas y acceso')).toBe('true');
    expect(expanded('Empresa')).toBe('false');
  });

  it('opens and closes a group from its header', () => {
    nav.pathname = '/setup/administracion/moneda';
    mount();
    fireEvent.click(header('Sellium'));
    expect(expanded('Sellium')).toBe('true');
    expect(within(screen.getByRole('navigation', { name: 'Sellium' })).getByRole('link', { name: 'Carpetas y reglas' })).toBeTruthy();
    fireEvent.click(header('Sellium'));
    expect(expanded('Sellium')).toBe('false');
    expect(screen.queryByRole('link', { name: 'Carpetas y reglas' })).toBeNull();
  });

  it('keeps Próximamente rows and licence gating inside the groups', () => {
    nav.pathname = '/setup/administracion/carpetas';
    mount();
    expect(screen.getAllByText('Próximamente')).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'Arconte' })).toBeNull();
  });

  it('remembers what was opened and closed across visits', () => {
    nav.pathname = '/setup/administracion/moneda';
    mount();
    fireEvent.click(header('Sellium'));
    fireEvent.click(header('Apps y menú'));
    fireEvent.click(header('Apps y menú'));
    fireEvent.click(header('Personas y acceso'));
    cleanup();
    mount();
    expect(expanded('Sellium')).toBe('true');
    expect(expanded('Personas y acceso')).toBe('true');
    expect(expanded('Apps y menú')).toBe('false');
  });

  it('lets the group of the open page be closed during the visit, and opens it again on arriving', () => {
    nav.pathname = '/setup/administracion/moneda';
    mount();
    fireEvent.click(header('Empresa'));
    expect(expanded('Empresa')).toBe('false');
    fireEvent.click(header('Empresa'));
    expect(expanded('Empresa')).toBe('true');
    fireEvent.click(header('Empresa'));
    cleanup();
    mount();
    expect(expanded('Empresa')).toBe('true');
  });

  it('while searching shows the matching items even inside collapsed groups, without toggling them', () => {
    nav.pathname = '/setup/administracion/moneda';
    mount();
    expect(expanded('Sellium')).toBe('false');
    fireEvent.change(search(), { target: { value: 'carpetas' } });
    expect(screen.getByRole('link', { name: 'Carpetas y reglas' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Moneda' })).toBeNull();
    fireEvent.change(search(), { target: { value: '' } });
    expect(expanded('Sellium')).toBe('false');
    expect(screen.queryByRole('link', { name: 'Carpetas y reglas' })).toBeNull();
  });
});
