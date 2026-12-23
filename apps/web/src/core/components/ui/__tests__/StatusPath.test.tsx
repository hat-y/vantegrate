// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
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
