// @vitest-environment jsdom
// Setup has one search, the header's: it finds settings first. Outside Setup the same button
// opens the search of screens, and «/» does too (sellium-records S0).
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

const mount = (inSetup = true) =>
  render(
    <>
      <GlobalSearch />
      {inSetup ? (
        <SetupShell sections={setupSectionsFor(['arconte'], [])}>
          <input aria-label="Campo de la página" />
        </SetupShell>
      ) : null}
    </>,
  );
const open = () => fireEvent.click(screen.getByRole('button', { name: 'Buscar en Configuración' }));
const input = () => screen.getByRole('textbox', { name: 'Buscar en Configuración' }) as HTMLInputElement;
const results = () => within(screen.getByRole('list', { name: 'Ajustes' })).getAllByRole('link');

beforeEach(() => {
  localStorage.clear();
  nav.push.mockClear();
});
afterEach(cleanup);

describe('Header search inside Setup', () => {
  it('is the only search, and finds settings first', () => {
    mount();
    expect(screen.queryByRole('textbox', { name: 'Buscar en Configuración' })).toBeNull();
    open();
    fireEvent.change(input(), { target: { value: 'conversaciones' } });
    expect(results().map((a) => a.getAttribute('href'))).toEqual(['/setup/administracion/carpetas']);
    expect(screen.queryByTestId('global-search-unavailable')).toBeNull();
  });

  it('finds only what the caller may open and never a «Próximamente» item', () => {
    mount();
    open();
    for (const value of ['correo entrante', 'herramientas', 'vantios']) {
      fireEvent.change(input(), { target: { value } });
      expect(screen.queryByRole('list', { name: 'Ajustes' })).toBeNull();
      expect(screen.getByText(new RegExp(`No hay elementos que coincidan con «${value}»`))).toBeTruthy();
      fireEvent.keyDown(input(), { key: 'Enter' });
    }
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('opens the first result with Enter and closes', () => {
    mount();
    open();
    fireEvent.change(input(), { target: { value: 'sellium' } });
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(nav.push).toHaveBeenCalledWith('/setup/administracion/carpetas');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([{ key: '/' }, { key: 'k', metaKey: true }, { key: 'k', ctrlKey: true }])(
    'opens on $key with the field focused',
    async (event) => {
      mount();
      fireEvent.keyDown(document.body, event);
      await vi.waitFor(() => expect(document.activeElement).toBe(input()));
    },
  );

  it('leaves «/» to the field being typed in', () => {
    mount();
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Campo de la página' }), { key: '/' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Header search outside Setup', () => {
  it('searches screens, not settings, from the button and from «/»', async () => {
    mount(false);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir búsqueda' }));
    const dialog = screen.getByRole('dialog', { name: 'Búsqueda' });
    expect(within(dialog).getByTestId('global-search-unavailable')).toBeTruthy();
    expect(within(dialog).queryByRole('textbox', { name: 'Buscar en Configuración' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar' }));
    fireEvent.keyDown(document.body, { key: '/' });
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Buscar pantalla' })),
    );
  });
});
