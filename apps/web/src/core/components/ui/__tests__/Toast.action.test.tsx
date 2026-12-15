// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ToastProvider, useToast } from '@/core/components/ui/Toast';

const holder: { toast?: ReturnType<typeof useToast>['toast'] } = {};
const api: ReturnType<typeof useToast>['toast'] = (m) => holder.toast!(m);
function Harness() {
  const { toast } = useToast();
  React.useEffect(() => {
    holder.toast = toast;
  }, [toast]);
  return null;
}
const mount = () =>
  render(
    <ToastProvider>
      <Harness />
    </ToastProvider>,
  );

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Toast', () => {
  it('still auto-dismisses a toast without action after 5 s, errors included', () => {
    mount();
    act(() => {
      api({ type: 'success', title: 'Guardado' });
      api({ type: 'error', title: 'Falló' });
    });
    expect(screen.getByText('Guardado')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(screen.getByText('Guardado')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText('Guardado')).toBeNull();
    expect(screen.queryByText('Falló')).toBeNull();
  });

  it('keeps an error toast with an action open until it is acted on', () => {
    const retry = vi.fn();
    mount();
    act(() => {
      api({ type: 'error', title: 'No se pudo guardar', action: { label: 'Reintentar', onClick: retry } });
    });
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText('No se pudo guardar')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('No se pudo guardar')).toBeNull();
  });

  it('keeps an error toast with an action until it is dismissed', () => {
    mount();
    act(() => {
      api({ type: 'error', title: 'No se pudo guardar', action: { label: 'Reintentar', onClick: vi.fn() } });
    });
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    const buttons = screen.getAllByRole('button');
    fireEvent.click(buttons[buttons.length - 1]);
    expect(screen.queryByText('No se pudo guardar')).toBeNull();
  });

  it('still auto-dismisses a non-error toast that has an action', () => {
    mount();
    act(() => {
      api({ type: 'success', title: 'Eliminado', action: { label: 'Deshacer', onClick: vi.fn() } });
    });
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.queryByText('Eliminado')).toBeNull();
  });
});
