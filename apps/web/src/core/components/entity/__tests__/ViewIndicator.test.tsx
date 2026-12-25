// @vitest-environment jsdom
// sellium-records S23b: what the list says about its saved view.

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ViewIndicator, { type ViewIndicatorProps } from '../ViewIndicator';

afterEach(cleanup);

const props = (over: Partial<ViewIndicatorProps> = {}): ViewIndicatorProps => ({
  saved: true,
  fromView: false,
  differs: true,
  canSave: true,
  linked: false,
  status: 'idle',
  errorMessage: null,
  onSave: vi.fn(),
  onReset: vi.fn(),
  onRemove: vi.fn(),
  ...over,
});
const button = (name: string) => screen.queryByRole('button', { name });

describe('ViewIndicator', () => {
  it('shows nothing while there is no view and nothing to save', () => {
    const { container } = render(<ViewIndicator {...props({ saved: false, differs: false })} />);
    expect(container.firstChild).toBeNull();
  });

  it('while the screen is the view, only says so and offers to take it away', () => {
    const given = props({ differs: false, fromView: true });
    render(<ViewIndicator {...given} />);
    expect(screen.getByTestId('view-state').textContent).toBe('Filtros de tu vista guardada.Quitar vista');
    fireEvent.click(button('Quitar vista')!);
    expect(given.onRemove).toHaveBeenCalledOnce();
  });

  it('offers to save the changes and to go back', () => {
    const given = props();
    render(<ViewIndicator {...given} />);
    expect(screen.getByRole('status').textContent).toBe('Lo que ves es distinto de tu vista guardada.');
    fireEvent.click(button('Guardar cambios')!);
    fireEvent.click(button('Volver a la vista')!);
    expect(given.onSave).toHaveBeenCalledOnce();
    expect(given.onReset).toHaveBeenCalledOnce();
  });

  it('without a view, offers to save one and nothing to go back to', () => {
    render(<ViewIndicator {...props({ saved: false })} />);
    expect(button('Guardar vista')).not.toBeNull();
    expect(button('Volver a la vista')).toBeNull();
  });

  it('cannot be saved twice while it is saving', () => {
    render(<ViewIndicator {...props({ status: 'saving' })} />);
    expect((button('Guardando…') as HTMLButtonElement).disabled).toBe(true);
  });

  it('says it was saved and keeps the focus there', () => {
    render(<ViewIndicator {...props({ status: 'saved', differs: false })} />);
    expect(screen.getByRole('status').textContent).toBe('Vista guardada.');
    expect(document.activeElement).toBe(screen.getByRole('status'));
  });

  it('says why it was not saved, with the button to try again', () => {
    render(<ViewIndicator {...props({ status: 'error', errorMessage: 'No se pudo guardar la vista.' })} />);
    expect(screen.getByRole('alert').textContent).toBe('No se pudo guardar la vista.');
    expect(button('Guardar cambios')).not.toBeNull();
  });
});
