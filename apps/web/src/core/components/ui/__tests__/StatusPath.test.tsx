// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import StatusPath from '../StatusPath';

describe('StatusPath', () => {
  afterEach(() => cleanup());

  const options = [
    { value: 'borrador', label: 'Borrador' },
    { value: 'confirmado', label: 'Confirmado' },
    { value: 'enviado', label: 'Enviado' },
    { value: 'entregado', label: 'Entregado' },
    { value: 'cancelado', label: 'Cancelado' },
  ];

  it('marks the current stage', () => {
    render(<StatusPath options={options} value="enviado" />);
    expect(
      screen.getByTestId('status-path-step-enviado').getAttribute('data-state'),
    ).toBe('current');
    expect(
      screen.getByTestId('status-path-step-borrador').getAttribute('data-state'),
    ).toBe('complete');
    expect(
      screen
        .getByTestId('status-path-step-entregado')
        .getAttribute('data-state'),
    ).toBe('upcoming');
  });

  it('exposes only the current stage as the current step', () => {
    render(<StatusPath options={options} value="enviado" />);
    // «cancelado» is not a step of a path that is not cancelled.
    const marked = options.slice(0, -1).filter(
      (o) => screen.getByTestId(`status-path-step-${o.value}`).getAttribute('aria-current') === 'step',
    );
    expect(marked.map((o) => o.value)).toEqual(['enviado']);
  });

  it('selects a stage as pending without calling onSelect until confirm', () => {
    const onSelect = vi.fn();
    render(
      <StatusPath options={options} value="borrador" onSelect={onSelect} />,
    );
    fireEvent.click(screen.getByTestId('status-path-step-confirmado'));
    expect(onSelect).not.toHaveBeenCalled();
    expect(
      screen
        .getByTestId('status-path-step-confirmado')
        .getAttribute('data-state'),
    ).toBe('pending');
    expect(screen.getByTestId('status-path-actions')).toBeDefined();
    expect(screen.getByTestId('status-path-actions').textContent).toMatch(
      /Seleccionado:\s*Confirmado/,
    );

    fireEvent.click(screen.getByTestId('status-path-confirm'));
    expect(onSelect).toHaveBeenCalledWith('confirmado');
  });

  it('cancels pending selection without calling onSelect', () => {
    const onSelect = vi.fn();
    render(
      <StatusPath options={options} value="borrador" onSelect={onSelect} />,
    );
    fireEvent.click(screen.getByTestId('status-path-step-enviado'));
    fireEvent.click(screen.getByTestId('status-path-cancel'));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.queryByTestId('status-path-actions')).toBeNull();
    expect(
      screen.getByTestId('status-path-step-enviado').getAttribute('data-state'),
    ).toBe('upcoming');
  });

  it('shows terminal note when cancelado is current', () => {
    render(<StatusPath options={options} value="cancelado" />);
    expect(screen.getByText(/Cancelado — sin pasos siguientes/i)).toBeDefined();
  });

  it('drops the pending selection when the value prop changes', () => {
    const onSelect = vi.fn();
    const { rerender } = render(
      <StatusPath options={options} value="borrador" onSelect={onSelect} />,
    );
    fireEvent.click(screen.getByTestId('status-path-step-confirmado'));
    expect(
      screen.getByTestId('status-path-step-confirmado').getAttribute('data-state'),
    ).toBe('pending');
    rerender(<StatusPath options={options} value="enviado" onSelect={onSelect} />);
    expect(
      screen.getByTestId('status-path-step-confirmado').getAttribute('data-state'),
    ).not.toBe('pending');
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('StatusPath with terminal values', () => {
  afterEach(() => cleanup());

  const stages = [
    { value: 'nuevo', label: 'Nuevo' },
    { value: 'propuesta', label: 'Propuesta' },
    { value: 'ganado', label: 'Ganado' },
    { value: 'perdido', label: 'Perdido' },
    { value: 'cancelado', label: 'Cancelado' },
  ];
  const road = () => within(screen.getByRole('list', { name: 'Estado' })).getByRole('list', { name: 'Pasos' });
  const names = (list: HTMLElement) => within(list).queryAllByRole('listitem').map((li) => li.textContent);
  const choose = (label: string) => {
    fireEvent.click(screen.getByRole('button', { name: label }));
    fireEvent.click(screen.getByRole('button', { name: 'Marcar como estado actual' }));
  };

  it('leaves it: the value is the red segment and the steps stay choosable, none done', () => {
    const onSelect = vi.fn();
    render(<StatusPath options={stages} value="perdido" onSelect={onSelect} />);
    const current = screen.getByText('Perdido');
    expect(current.getAttribute('aria-current')).toBe('step');
    expect(road().contains(current)).toBe(false);
    expect(names(road())).toEqual(['Nuevo', 'Propuesta', 'Ganado']);
    for (const step of stages.slice(0, 3)) {
      expect(screen.getByTestId(`status-path-step-${step.value}`).getAttribute('data-state')).toBe(
        'upcoming',
      );
    }
    expect(screen.queryByText(/sin pasos siguientes/)).toBeNull();
    choose('Propuesta');
    expect(onSelect).toHaveBeenCalledWith('propuesta');
  });

  it('reaches it: the terminal options come after the road, not as steps of it', () => {
    const onSelect = vi.fn();
    render(<StatusPath options={stages} value="propuesta" onSelect={onSelect} />);
    expect(names(road())).toEqual(['Nuevo', 'Propuesta', 'Ganado']);
    const exits = screen.getByRole('list', { name: 'Otros estados' });
    expect(names(exits)).toEqual(['Perdido', 'Cancelado']);
    expect(road().compareDocumentPosition(exits) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Perdido' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Marcar como estado actual' })).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
    choose('Perdido');
    expect(onSelect).toHaveBeenCalledWith('perdido');
  });

  it('moves from one terminal value to another', () => {
    const onSelect = vi.fn();
    render(<StatusPath options={stages} value="perdido" onSelect={onSelect} />);
    expect(names(screen.getByRole('list', { name: 'Otros estados' }))).toEqual(['Cancelado']);
    choose('Cancelado');
    expect(onSelect).toHaveBeenCalledWith('cancelado');
  });

  it('read only, it stays one red segment or the road alone', () => {
    const { rerender } = render(<StatusPath options={stages} value="perdido" />);
    const items = () => names(screen.getByRole('list', { name: 'Estado' }));
    expect(items()).toEqual(['Perdido — sin pasos siguientes']);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<StatusPath options={stages} value="propuesta" onSelect={vi.fn()} disabled />);
    expect(items()).toEqual(['Nuevo', 'Propuesta', 'Ganado']);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
