// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// useEntityFormToasts.test.ts — FE-003 / FE-004 helper.
// ---------------------------------------------------------------------------

import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, act } from '@testing-library/react';
import { useEntityFormToasts } from '../useEntityFormToasts';

const mockToast = vi.fn();

vi.mock('@/core/components/ui/Toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock('@/core/lib/registry/entityLabels', () => ({
  singularLabelEs: (apiName: string) => {
    if (apiName === 'Customer') return 'cliente';
    if (apiName === 'Order') return 'pedido';
    return apiName.toLowerCase();
  },
}));

interface HarnessProps {
  apiName: string;
  onReady: (h: ReturnType<typeof useEntityFormToasts>) => void;
}

function Harness({ apiName, onReady }: HarnessProps) {
  const handlers = useEntityFormToasts(apiName);
  React.useEffect(() => {
    onReady(handlers);
  }, [handlers, onReady]);
  return null;
}

describe('useEntityFormToasts', () => {
  it('onSuccess is a no-op so the parent (CreateEntityButton) can own the success toast', () => {
    // Regression guard for the double-toast bug: when an Order is created
    // through CreateEntityButton, only the "creado" toast should fire.
    // EntityForm still calls toasts.onSuccess() (kept as a hook for future
    // non-modal flows), but the helper itself must not emit any toast.
    let handlers: ReturnType<typeof useEntityFormToasts> | null = null;
    render(
      React.createElement(Harness, {
        apiName: 'Order',
        onReady: (h: ReturnType<typeof useEntityFormToasts>) => {
          handlers = h;
        },
      }),
    );

    act(() => {
      handlers!.onSuccess();
    });

    expect(mockToast).not.toHaveBeenCalled();
  });

  it('onError calls toast.error with the envelope message and preserves the code', () => {
    let handlers: ReturnType<typeof useEntityFormToasts> | null = null;
    render(
      React.createElement(Harness, {
        apiName: 'Order',
        onReady: (h: ReturnType<typeof useEntityFormToasts>) => {
          handlers = h;
        },
      }),
    );

    act(() => {
      handlers!.onError({ code: 'VALIDATION_ERROR', message: 'La cantidad no es válida.' });
    });

    expect(mockToast).toHaveBeenCalledWith({
      type: 'error',
      title: 'No se pudo guardar',
      description: 'La cantidad no es válida.',
    });
  });

  it('onError falls back to default message when envelope has none', () => {
    let handlers: ReturnType<typeof useEntityFormToasts> | null = null;
    render(
      React.createElement(Harness, {
        apiName: 'Order',
        onReady: (h: ReturnType<typeof useEntityFormToasts>) => {
          handlers = h;
        },
      }),
    );

    act(() => {
      handlers!.onError({});
    });

    expect(mockToast).toHaveBeenCalledWith({
      type: 'error',
      title: 'No se pudo guardar',
      description: 'No se pudo guardar el registro',
    });
  });

  it('onError still fires (regression guard for the success-path fix)', () => {
    // Triangulation: only onSuccess was changed. onError must still emit.
    let handlers: ReturnType<typeof useEntityFormToasts> | null = null;
    render(
      React.createElement(Harness, {
        apiName: 'Order',
        onReady: (h: ReturnType<typeof useEntityFormToasts>) => {
          handlers = h;
        },
      }),
    );

    act(() => {
      handlers!.onError({ code: 'STOCK_INSUFFICIENT', message: 'No hay stock' });
    });

    expect(mockToast).toHaveBeenCalledWith({
      type: 'error',
      title: 'No se pudo guardar',
      description: 'No hay stock',
    });
  });
});