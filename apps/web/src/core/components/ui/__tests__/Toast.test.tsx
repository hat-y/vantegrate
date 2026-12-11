// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// Toast.test.tsx — A11Y-001 (role + aria-live + aria-atomic) + smoke tests.
// ---------------------------------------------------------------------------

import React from 'react';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import { ToastProvider, useToast } from '@/core/components/ui/Toast';

function Harness({ onReady }: { onReady?: (api: ReturnType<typeof useToast>['toast']) => void }) {
  const { toast } = useToast();
  React.useEffect(() => {
    onReady?.(toast);
  }, [toast]);
  return null;
}

function getContainer() {
  return document.querySelector(
    '[role="region"], [role="alert"]',
  ) as HTMLElement | null;
}

describe('Toast — A11Y-001 (aria-live container)', () => {
  beforeEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    cleanup();
  });

  it('(A11Y-001.a) container has role="region" aria-live="polite" aria-atomic="true" for success/info', () => {
    let api!: ReturnType<typeof useToast>["toast"];
    render(
      <ToastProvider>
        <Harness onReady={(a) => (api = a)} />
      </ToastProvider>,
    );

    act(() => {
      api({ type: 'success', title: 'Pedido guardado' });
    });

    const container = getContainer();
    expect(container).toBeTruthy();
    expect(container!.getAttribute('role')).toBe('region');
    expect(container!.getAttribute('aria-live')).toBe('polite');
    expect(container!.getAttribute('aria-atomic')).toBe('true');
  });

  it('(A11Y-001.b) container has role="alert" aria-live="assertive" when any toast is an error', () => {
    let api!: ReturnType<typeof useToast>["toast"];
    render(
      <ToastProvider>
        <Harness onReady={(a) => (api = a)} />
      </ToastProvider>,
    );

    act(() => {
      api({ type: 'error', title: 'Falló' });
    });

    const container = getContainer();
    expect(container).toBeTruthy();
    expect(container!.getAttribute('role')).toBe('alert');
    expect(container!.getAttribute('aria-live')).toBe('assertive');
    expect(container!.getAttribute('aria-atomic')).toBe('true');
  });

  it('(A11Y-001.c) renders the toast title into the live region', () => {
    let api!: ReturnType<typeof useToast>["toast"];
    render(
      <ToastProvider>
        <Harness onReady={(a) => (api = a)} />
      </ToastProvider>,
    );

    act(() => {
      api({ type: 'success', title: 'Pedido guardado' });
    });

    const container = getContainer();
    expect(container).toBeTruthy();
    expect(container!.textContent).toContain('Pedido guardado');
  });

  it('(A11Y-001.d) renders description when provided', () => {
    let api!: ReturnType<typeof useToast>["toast"];
    render(
      <ToastProvider>
        <Harness onReady={(a) => (api = a)} />
      </ToastProvider>,
    );

    act(() => {
      api({
        type: 'success',
        title: 'Pedido guardado',
        description: 'ID rec-42',
      });
    });

    const container = getContainer();
    expect(container).toBeTruthy();
    expect(container!.textContent).toContain('ID rec-42');
  });

  it('stacks every toast at the top right, under the app bar', () => {
    let api!: ReturnType<typeof useToast>["toast"];
    render(
      <ToastProvider>
        <Harness onReady={(a) => (api = a)} />
      </ToastProvider>,
    );

    act(() => {
      api({ type: 'success', title: 'Archivo generado' });
      api({ type: 'success', title: 'Se aceptó 1 archivo' });
    });

    const stack = getContainer();
    expect(stack?.className).toContain('top-32');
    expect(stack?.className).toContain('right-4');
    expect(stack?.textContent).toContain('Archivo generado');
    expect(stack?.textContent).toContain('Se aceptó 1 archivo');
  });
});