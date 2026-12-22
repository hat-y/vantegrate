// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Copy, Trash2 } from 'lucide-react';
import { SetupRowMenu } from '../ui';

afterEach(cleanup);

const setup = () => {
  const clone = vi.fn();
  const remove = vi.fn();
  render(
    <SetupRowMenu
      label="Ventas"
      items={[
        { label: 'Clonar', icon: Copy, onSelect: clone },
        { label: 'Eliminar', icon: Trash2, danger: true, disabled: true, title: 'Lo gestiona Vantegrate', onSelect: remove },
      ]}
    />,
  );
  const button = screen.getByRole('button', { name: 'Acciones de «Ventas»' });
  return { clone, remove, button };
};

describe('SetupRowMenu', () => {
  it('opens on its button with the focus on the first item, and Escape gives the focus back', () => {
    const { button } = setup();
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Clonar' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('runs the chosen item and closes; a disabled one says why and does nothing', () => {
    const { button, clone, remove } = setup();
    fireEvent.click(button);
    const blocked = screen.getByRole('menuitem', { name: 'Eliminar' }) as HTMLButtonElement;
    expect(blocked.disabled).toBe(true);
    expect(blocked.title).toBe('Lo gestiona Vantegrate');
    fireEvent.click(blocked);
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Clonar' }));
    expect(clone).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('closes with a click outside', () => {
    const { button } = setup();
    fireEvent.click(button);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
