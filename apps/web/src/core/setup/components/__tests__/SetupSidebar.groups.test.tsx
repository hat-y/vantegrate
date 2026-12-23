// @vitest-environment jsdom
// T10 / S12: the sidebar groups are large collapsible headers; product apps nest under Aplicaciones;
// active parents & groups start open and the state is remembered. Searching is the header's (SetupSearch.header).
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

beforeEach(() => {
  localStorage.clear();
  nav.pathname = '/setup';
});
afterEach(cleanup);

describe('Setup sidebar groups', () => {
  it('renders top-level groups and nested app groups under Aplicaciones with aria-expanded', () => {
    mount(['arconte', 'vantios']);
    for (const g of ['Personas y acceso', 'Empresa', 'Aplicaciones']) {
      const b = header(g);
      expect(b.hasAttribute('aria-expanded')).toBe(true);
      expect(b.className).toContain('w-full');
      expect(b.className).toContain('min-h-11');
      expect(b.className).toContain('font-normal');
    }
    expect(expanded('Aplicaciones')).toBe('false');
    fireEvent.click(header('Aplicaciones'));
    expect(expanded('Aplicaciones')).toBe('true');
    for (const app of ['Sellium', 'Arconte', 'VantiOS']) {
      const b = header(app);
      expect(b.hasAttribute('aria-expanded')).toBe(true);
      expect(b.className).toContain('w-full');
    }
  });

  it('opens only the group of the current page by default', () => {
    nav.pathname = '/setup/administracion/navegacion';
    mount();
    expect(expanded('Empresa')).toBe('true');
    expect(expanded('Personas y acceso')).toBe('false');
    expect(expanded('Aplicaciones')).toBe('false');
    expect(screen.getByRole('link', { name: 'Apps de la empresa' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Usuarios' })).toBeNull();
  });

  it('hover, press and the current page share one warm tone, one weight and no side stripe', () => {
    nav.pathname = '/setup/administracion/navegacion';
    mount();
    const current = screen.getByRole('link', { name: 'Apps de la empresa' });
    const other = screen.getByRole('link', { name: 'Datos de la empresa' });
    expect(current.getAttribute('aria-current')).toBe('page');
    expect(current.className).toContain('bg-surface-workspace');
    expect(other.className).toContain('hover:bg-surface-workspace/60');
    expect(other.className).toContain('active:bg-surface-workspace');
    // Three levels: the group in near-black, its pages in gray and the current one in the brand navy.
    expect(header('Empresa').className).toContain('text-text-main');
    expect(other.className).toContain('text-text-muted');
    expect(current.className).toContain('text-primary');
    for (const link of [current, other]) {
      expect(link.className).toContain('font-normal');
      expect(link.className).not.toMatch(/border-l|font-semibold|surface-alt/);
    }
  });

  it('opens both Aplicaciones and the active app sub-group when viewing an app page', () => {
    nav.pathname = '/setup/arconte/alertas';
    mount(['arconte']);
    expect(expanded('Aplicaciones')).toBe('true');
    expect(expanded('Arconte')).toBe('true');
    expect(expanded('Sellium')).toBe('false');
    expect(screen.getByRole('link', { name: 'Alertas' })).toBeTruthy();
  });

  it('opens no group on the Setup home, where Resumen is the current page', () => {
    mount();
    expect(expanded('Personas y acceso')).toBe('false');
    expect(expanded('Empresa')).toBe('false');
    expect(screen.getByRole('link', { name: 'Resumen' }).getAttribute('aria-current')).toBe('page');
  });

  it('opens and closes nested app groups under Aplicaciones', () => {
    nav.pathname = '/setup/administracion/navegacion';
    mount();
    fireEvent.click(header('Aplicaciones'));
    fireEvent.click(header('Sellium'));
    expect(expanded('Sellium')).toBe('true');
    expect(
      within(screen.getByRole('navigation', { name: 'Sellium' })).getByRole('link', {
        name: 'Carpetas y reglas',
      }),
    ).toBeTruthy();
    fireEvent.click(header('Sellium'));
    expect(expanded('Sellium')).toBe('false');
    expect(screen.queryByRole('link', { name: 'Carpetas y reglas' })).toBeNull();
  });

  it('leaves Próximamente rows out of the sidebar and keeps the licence gating', () => {
    nav.pathname = '/setup/administracion/carpetas';
    mount();
    expect(expanded('Aplicaciones')).toBe('true');
    expect(expanded('Sellium')).toBe('true');
    expect(screen.queryByText('Próximamente')).toBeNull();
    expect(screen.queryByText('Plantillas de prompt')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Arconte' })).toBeNull();
  });

  it('remembers what was opened and closed across visits', () => {
    nav.pathname = '/setup/administracion/navegacion';
    mount(['arconte']);
    fireEvent.click(header('Aplicaciones'));
    fireEvent.click(header('Sellium'));
    fireEvent.click(header('Arconte'));
    fireEvent.click(header('Arconte'));
    fireEvent.click(header('Personas y acceso'));
    cleanup();
    mount(['arconte']);
    expect(expanded('Aplicaciones')).toBe('true');
    expect(expanded('Sellium')).toBe('true');
    expect(expanded('Personas y acceso')).toBe('true');
    expect(expanded('Arconte')).toBe('false');
  });

  it('lets the group of the open page be closed during the visit, and opens it again on arriving', () => {
    nav.pathname = '/setup/administracion/navegacion';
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
});
