// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Link from 'next/link';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: router.push }), usePathname: () => '/setup' }));

import {
  SaveBar,
  SetupField,
  SetupPageHeader,
  SetupSection,
  SetupTabs,
  SwitchRow,
  useUnsavedChangesGuard,
} from '../ui';

afterEach(() => {
  cleanup();
  router.push.mockClear();
});

describe('SaveBar', () => {
  it('renders nothing without changes', () => {
    const { container } = render(<SaveBar dirty={false} onDiscard={vi.fn()} onSave={vi.fn()} />);
    expect(container.textContent).toBe('');
  });

  it('names the dirty tabs and runs Descartar / Guardar cambios', () => {
    const onDiscard = vi.fn();
    const onSave = vi.fn();
    render(<SaveBar dirty dirtyTabs={['Datos', 'Apps y acciones']} onDiscard={onDiscard} onSave={onSave} />);
    expect(screen.getByText('Tenés cambios sin guardar')).toBeTruthy();
    expect(screen.getByText('En Datos y Apps y acciones.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('disables both buttons while saving', () => {
    render(<SaveBar dirty saving onDiscard={vi.fn()} onSave={vi.fn()} />);
    expect((screen.getByRole('button', { name: 'Descartar' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Guardando…' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('SetupTabs', () => {
  const tabs = [
    { id: 'a', label: 'Resumen' },
    { id: 'b', label: 'Datos', dirty: true },
    { id: 'c', label: 'Personas' },
  ];
  it('is an accessible tablist with a dirty dot only on the dirty tab', () => {
    render(<SetupTabs label="Conjunto" prefix="t" tabs={tabs} value="a" onChange={vi.fn()} />);
    expect(screen.getByRole('tablist', { name: 'Conjunto' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Resumen' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Datos, con cambios sin guardar' })).toBeTruthy();
    expect(screen.getAllByText(', con cambios sin guardar')).toHaveLength(1);
  });

  it('moves with the arrows, Home and End', () => {
    const onChange = vi.fn();
    render(<SetupTabs label="Conjunto" prefix="t" tabs={tabs} value="a" onChange={onChange} />);
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Resumen' }), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('b');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Resumen' }), { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith('c');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Resumen' }), { key: 'End' });
    expect(onChange).toHaveBeenLastCalledWith('c');
  });
});

describe('layout primitives', () => {
  it('header, section and field expose their text and wiring', () => {
    render(
      <>
        <SetupPageHeader crumbs={[{ label: 'Configuración', href: '/setup' }, { label: 'Moneda' }]} title="Moneda" description="Elegí la moneda." actions={<button type="button">Acción</button>} />
        <SetupSection id="x" title="Preferencias" hint="Una línea." actions={<button type="button">Otra</button>}>
          <SetupField id="f" label="Nombre" hint="Ayuda" error="Falta">
            {(aria) => <input {...aria} />}
          </SetupField>
        </SetupSection>
      </>,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Moneda' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Preferencias' })).toBeTruthy();
    const input = screen.getByLabelText('Nombre');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe('f-hint f-error');
    expect(screen.getByRole('alert').textContent).toBe('Falta');
  });

  it('SwitchRow toggles through onChange', () => {
    const onChange = vi.fn();
    render(<SwitchRow id="s" label="Activo" checked={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Activo' }));
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

function Guarded({ dirty }: { dirty: boolean }) {
  const guard = useUnsavedChangesGuard(dirty);
  return (
    <div>
      <Link href="/setup/administracion/users">Usuarios</Link>
      <Link href={window.location.pathname}>Aquí</Link>
      <span data-testid="pending">{guard.pendingHref ?? ''}</span>
      <button type="button" onClick={guard.leave}>Salir</button>
      <button type="button" onClick={guard.stay}>Quedarme</button>
    </div>
  );
}

describe('useUnsavedChangesGuard', () => {
  it('does not interfere while there are no changes', () => {
    render(<Guarded dirty={false} />);
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    act(() => {
      screen.getByText('Usuarios').dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(false);
    expect(screen.getByTestId('pending').textContent).toBe('');
  });

  it('holds a link click back, then leaves or stays on the answer', () => {
    render(<Guarded dirty />);
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    act(() => {
      screen.getByText('Usuarios').dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(true);
    expect(screen.getByTestId('pending').textContent).toBe('/setup/administracion/users');
    fireEvent.click(screen.getByRole('button', { name: 'Quedarme' }));
    expect(screen.getByTestId('pending').textContent).toBe('');
    expect(router.push).not.toHaveBeenCalled();

    act(() => {
      screen.getByText('Usuarios').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Salir' }));
    expect(router.push).toHaveBeenCalledWith('/setup/administracion/users');
  });

  it('lets a link to the same page and new-tab clicks through', () => {
    render(<Guarded dirty />);
    const same = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    const newTab = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
    act(() => {
      screen.getByText('Aquí').dispatchEvent(same);
      screen.getByText('Usuarios').dispatchEvent(newTab);
    });
    expect(same.defaultPrevented).toBe(false);
    expect(newTab.defaultPrevented).toBe(false);
  });

  it('asks the browser before closing the tab only with changes', () => {
    const { rerender } = render(<Guarded dirty={false} />);
    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
    rerender(<Guarded dirty />);
    const dirty = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });
});
