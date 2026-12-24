// @vitest-environment jsdom
// standard-record-header S12: «/» moves to the search of the list from anywhere except where the
// person writes, and opens the general search where there is no list search. One rule for every
// screen: it lives with the general search, which every screen of the app mounts.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/sellium/orders',
}));

import GlobalSearch from '../GlobalSearch';
import SearchInput from '../SearchInput';
import Modal from '../Modal';
import { SetupSearch } from '@/core/setup/components/ui/SetupList';
import { SetupSearchInput } from '@/core/setup/components/SetupSearchInput';

afterEach(cleanup);

/** True when the key was taken (the browser would not type it). */
const press = (target: Element, init: KeyboardEventInit = {}) =>
  !fireEvent.keyDown(target, { key: '/', ...init });

const general = () => screen.queryByRole('dialog', { name: 'Búsqueda' });

function Page({ children }: { children?: React.ReactNode }) {
  return (
    <>
      <GlobalSearch />
      <input type="checkbox" aria-label="fila" />
      <input type="radio" aria-label="opción" />
      <select aria-label="estado">
        <option>uno</option>
      </select>
      <button type="button">Exportar</button>
      <input aria-label="nombre" />
      <input type="number" aria-label="monto" />
      <textarea aria-label="notas" />
      <div contentEditable suppressContentEditableWarning data-testid="editor">
        <span data-testid="inside-editor">texto</span>
      </div>
      {children}
    </>
  );
}

const listSearch = <SearchInput value="" onChange={vi.fn()} testId="list-search" />;

describe('«/» with a list search on the screen', () => {
  it('moves to it from anywhere the person is not writing, Shift included', () => {
    render(<Page>{listSearch}</Page>);
    const search = screen.getByTestId('list-search');
    const places = [
      document.body,
      screen.getByRole('checkbox', { name: 'fila' }),
      screen.getByRole('radio', { name: 'opción' }),
      screen.getByRole('combobox', { name: 'estado' }),
      screen.getByRole('button', { name: 'Exportar' }),
    ];
    for (const place of places) {
      (place as HTMLElement).focus();
      expect(press(place, { shiftKey: true })).toBe(true);
      expect(document.activeElement).toBe(search);
      (search as HTMLElement).blur();
    }
    expect(general()).toBeNull();
  });

  it('is typed, and nothing moves, where the person writes', () => {
    render(<Page>{listSearch}</Page>);
    const places = [
      screen.getByRole('textbox', { name: 'nombre' }),
      screen.getByRole('spinbutton', { name: 'monto' }),
      screen.getByRole('textbox', { name: 'notas' }),
      screen.getByTestId('editor'),
      screen.getByTestId('inside-editor'),
      screen.getByTestId('list-search'),
    ];
    for (const place of places) {
      expect(press(place)).toBe(false);
    }
    expect(document.activeElement).toBe(document.body);
    expect(general()).toBeNull();
  });

  it('leaves combinations with Ctrl, Cmd or Alt to the browser', () => {
    render(<Page>{listSearch}</Page>);
    for (const modifier of ['ctrlKey', 'metaKey', 'altKey']) {
      expect(press(document.body, { [modifier]: true })).toBe(false);
    }
    expect(document.activeElement).toBe(document.body);
  });

  it('does not reach behind an open dialog', () => {
    render(
      <Page>
        {listSearch}
        <Modal open onClose={vi.fn()} title="Confirmar" description="¿Seguro?">
          <button type="button">Sí</button>
        </Modal>
      </Page>,
    );
    const yes = screen.getByRole('button', { name: 'Sí' });
    yes.focus();
    expect(press(yes)).toBe(false);
    expect(document.activeElement).toBe(yes);
  });

  it('does nothing from inside any dialog, modal or not', () => {
    render(
      <Page>
        {listSearch}
        <div role="dialog" aria-label="Filtros">
          <button type="button">Aplicar</button>
        </div>
        <dialog open aria-label="Columnas">
          <button type="button">Listo</button>
        </dialog>
      </Page>,
    );
    for (const name of ['Aplicar', 'Listo']) {
      const button = screen.getByRole('button', { name });
      button.focus();
      expect(press(button)).toBe(false);
      expect(document.activeElement).toBe(button);
    }
    expect(general()).toBeNull();
  });

  it('prefers the list to the search of its section', () => {
    render(
      <Page>
        <SetupSearchInput value="" onChange={vi.fn()} />
        <SetupSearch id="find" placeholder="Buscar por nombre" value="" onChange={vi.fn()} />
      </Page>,
    );
    press(document.body);
    expect(document.activeElement).toBe(screen.getByPlaceholderText('Buscar por nombre'));
  });
});

describe('«/» without a list search', () => {
  it('opens the general search, from a tick box too', () => {
    render(<Page />);
    const box = screen.getByRole('checkbox', { name: 'fila' });
    box.focus();
    expect(press(box)).toBe(true);
    expect(general()).not.toBeNull();
  });

  it('moves to the search of the section when there is one', () => {
    render(
      <Page>
        <SetupSearchInput value="" onChange={vi.fn()} />
      </Page>,
    );
    press(document.body);
    expect(document.activeElement).toBe(
      screen.getByRole('textbox', { name: 'Buscar en Configuración' }),
    );
    expect(general()).toBeNull();
  });

  it('skips a search that is not shown', () => {
    render(
      <Page>
        <div hidden>{listSearch}</div>
      </Page>,
    );
    press(document.body);
    expect(general()).not.toBeNull();
  });
});
