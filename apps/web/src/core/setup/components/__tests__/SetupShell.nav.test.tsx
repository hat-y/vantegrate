// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

const nav = vi.hoisted(() => ({ push: vi.fn(), pathname: '/setup' }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push }),
  usePathname: () => nav.pathname,
}));

import GlobalSearch from '@/core/components/ui/GlobalSearch';
import { SetupShell } from '../SetupShell';
import { setupSectionsFor } from '../../sections';
import { EMAIL_MAILBOX_PERMISSION } from '../../administracionSection';
import { readSetupVisits } from '@/core/tabs/setupRecents';

const GRANT = 'tool.vantios-models:execute';

function mount(
  modules: string[] = [],
  permissions: string[] = [],
  page: React.ReactNode = <p>Página</p>,
) {
  return render(
    <>
      <GlobalSearch />
      <SetupShell sections={setupSectionsFor(modules, permissions)}>{page}</SetupShell>
    </>,
  );
}
/** Opens the header search and returns its field. */
function headerSearch(): HTMLInputElement {
  fireEvent.click(screen.getByRole('button', { name: 'Buscar en Configuración' }));
  return screen.getByRole('textbox', { name: 'Buscar en Configuración' }) as HTMLInputElement;
}
const resultHrefs = () =>
  within(screen.getByRole('list', { name: 'Ajustes' }))
    .getAllByRole('link')
    .map((a) => a.getAttribute('href'));

beforeEach(() => {
  localStorage.clear();
  nav.push.mockClear();
  nav.pathname = '/setup';
});
afterEach(cleanup);

describe('Setup sidebar', () => {
  it('has no search of its own nor a «Configuración» link', () => {
    mount([], [], null);
    const aside = screen.getByRole('complementary');
    expect(within(aside).queryByRole('link', { name: 'Configuración' })).toBeNull();
    expect(within(aside).queryByRole('textbox')).toBeNull();
  });

  it('groups core sections cleanly and nests licensed apps under Aplicaciones', () => {
    mount(['arconte', 'vantios'], [GRANT]);
    fireEvent.click(screen.getByRole('button', { name: 'Aplicaciones' }));
    const names = screen.getAllByRole('navigation').map((n) => n.getAttribute('aria-label'));
    expect(names).toEqual([
      'Personas y acceso',
      'Empresa',
      'Sellium',
      'Arconte',
      'VantiOS',
    ]);
    expect(screen.queryByText('Administración')).toBeNull();
    expect(screen.queryByText('Agentes')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Personas y acceso' }));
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

  it('has no menu button nor drawer: a phone goes back with the link of each page', () => {
    nav.pathname = '/setup/arconte/alertas';
    mount(['arconte']);
    expect(screen.queryByRole('button', { name: 'Configuración' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('finds items by label and description from the header', () => {
    nav.pathname = '/setup/administracion/empresa';
    mount([], [], <h1>Datos de la empresa</h1>);
    const search = headerSearch();
    fireEvent.change(search, { target: { value: 'conversaciones' } });
    expect(resultHrefs()).toEqual(['/setup/administracion/carpetas']);
    fireEvent.change(search, { target: { value: 'invitar' } });
    expect(resultHrefs()).toEqual(['/setup/administracion/users']);
  });

  it('never finds a Próximamente item and shows the empty state', () => {
    mount([]);
    const search = headerSearch();
    for (const value of ['herramientas', 'plantillas']) {
      fireEvent.change(search, { target: { value } });
      expect(screen.queryByRole('list', { name: 'Ajustes' })).toBeNull();
      expect(screen.getByText(new RegExp(`No hay elementos que coincidan con «${value}»`))).toBeTruthy();
    }
    expect(screen.queryByText('Próximamente')).toBeNull();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('opens the first real result with Enter', () => {
    mount([]);
    const search = headerSearch();
    fireEvent.change(search, { target: { value: 'sellium' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(nav.push).toHaveBeenCalledWith('/setup/administracion/carpetas');
  });

  it('focuses the search with the / shortcut', async () => {
    mount([]);
    // The shortcut is the app's: it lives with the general search of the top bar.
    render(<GlobalSearch />);
    fireEvent.keyDown(document.body, { key: '/' });
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Buscar en Configuración' })),
    );
  });

  it('remembers the pages entered, a detail under its page', () => {
    nav.pathname = '/setup/administracion/correo/abc';
    mount([], [EMAIL_MAILBOX_PERMISSION]);
    expect(readSetupVisits().map((v) => v.href)).toEqual(['/setup/administracion/correo']);
  });
});
