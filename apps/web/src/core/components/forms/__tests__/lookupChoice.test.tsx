// @vitest-environment jsdom
//
// Choosing, showing and clearing a reference work by record id, never by its label: two records may
// share a name (or have none). A record the person cannot see is never a choice, and saving a form
// that holds one keeps it. Only HTTP is faked.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import LookupField from '@/core/components/forms/LookupField';
import { resetLookupOptionsCache } from '@/core/components/forms/lookupOptions';
import FilterPanel from '@/core/components/entity/FilterPanel';
import OrderItemCreateButton from '@/core/components/entity/OrderItemCreateButton';
import { PermissionProvider } from '@/core/components/entity/PermissionProvider';
import { ToastProvider } from '@/core/components/ui/Toast';
import type { FieldDefinition } from '@/core/types/customObjects';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const field: FieldDefinition = {
  id: 'f',
  objectId: 'o',
  apiName: 'customerId',
  label: 'Cliente',
  kind: 'lookup',
  required: false,
  isUnique: false,
  defaultValue: null,
  config: { objectApiName: 'Customer' },
  isIndexed: false,
  isActive: true,
  displayOrder: 1,
  version: 1,
  createdAt: '',
  updatedAt: '',
};

const twins = (label: string) => [
  { value: 'id-A', label },
  { value: 'id-B', label },
];

const fetchMock = vi.fn();
beforeEach(() => {
  resetLookupOptionsCache();
  fetchMock.mockReset().mockResolvedValue({ ok: true, json: async () => ({ items: [] }) });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const input = () => screen.getByRole('combobox') as HTMLInputElement;
const options = () => screen.getAllByRole('option');

function lookup(value: string, list: Array<{ value: string; label: string; unresolved?: boolean }>) {
  const onChange = vi.fn();
  renderWithQuery(<LookupField field={field} value={value} options={list} onChange={onChange} />);
  act(() => input().focus());
  return onChange;
}

describe('LookupField', () => {
  it.each(['Sin nombre', 'Ana Gómez'])('con dos «%s» elige el que se toca', (label) => {
    for (const [index, id] of ['id-A', 'id-B'].entries()) {
      const onChange = lookup('', twins(label));
      fireEvent.mouseDown(options()[index]!);
      expect(onChange).toHaveBeenCalledWith(id);
      cleanup();
    }
  });

  it('marca como elegido el registro correcto entre dos iguales', () => {
    lookup('id-B', twins('Ana Gómez'));
    expect(input().value).toBe('Ana Gómez');
    expect(options().map((o) => o.textContent)).toEqual(['Ana Gómez', 'Ana Gómez✓']);
  });

  it('Enter sobre lo que ya estaba elegido no cambia de registro', () => {
    const onChange = lookup('id-B', twins('Ana Gómez'));
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('id-B');
  });

  it('Enter sin haber elegido nada no cambia el valor', () => {
    const list = [{ value: 'id-A', label: 'Alfa' }, { value: 'id-B', label: 'Beta' }];
    for (const value of ['', 'id-X']) {
      const onChange = lookup(value, value ? [...list, { value, label: 'No tenés permiso para verlo', unresolved: true }] : list);
      fireEvent.keyDown(input(), { key: 'Enter' });
      expect(onChange).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it('un segundo Enter no elige otro registro, con el teclado ni con el mouse', () => {
    const list = [{ value: 'id-A', label: 'Alfa' }, { value: 'id-B', label: 'Beta' }];
    for (const pick of [
      () => {
        fireEvent.change(input(), { target: { value: 'Bet' } });
        fireEvent.keyDown(input(), { key: 'Enter' });
      },
      () => fireEvent.mouseDown(options()[1]!),
    ]) {
      const onChange = lookup('', list);
      pick();
      fireEvent.keyDown(input(), { key: 'Enter' });
      expect(onChange.mock.calls).toEqual([['id-B']]);
      cleanup();
    }
  });

  it('las flechas recorren las opciones y Enter elige la marcada', () => {
    const list = [{ value: 'id-A', label: 'Alfa' }, { value: 'id-B', label: 'Beta' }, { value: 'id-C', label: 'Gama' }];
    for (const [keys, id] of [[['ArrowDown'], 'id-A'], [['ArrowDown', 'ArrowDown'], 'id-B'], [['ArrowUp'], 'id-C']] as const) {
      const onChange = lookup('', list);
      for (const key of keys) fireEvent.keyDown(input(), { key });
      fireEvent.keyDown(input(), { key: 'Enter' });
      expect(onChange.mock.calls).toEqual([[id]]);
      cleanup();
    }
  });

  it('borrar el texto y salir quita el valor', () => {
    const onChange = lookup('id-B', twins('Ana Gómez'));
    fireEvent.change(input(), { target: { value: '' } });
    fireEvent.blur(input());
    expect(onChange.mock.calls).toEqual([['']]);
  });

  it('lo que la persona no puede ver se muestra pero no se puede elegir', () => {
    const onChange = lookup('id-X', [
      { value: 'id-A', label: 'Ana' },
      { value: 'id-X', label: 'No tenés permiso para verlo', unresolved: true },
    ]);
    expect(input().value).toBe('No tenés permiso para verlo');
    expect(options().map((o) => o.textContent)).toEqual(['Ana']);
    fireEvent.blur(input());
    expect(onChange).not.toHaveBeenCalled();
  });

  it('sin opciones del servidor, un pedido sin nombre se reconoce por su número', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ items: [{ id: 'o1', data: { orderNumber: 'ORD-2026-007' } }, { id: 'o2', data: {} }] }),
    });
    lookup('', []);
    await waitFor(() => expect(options().map((o) => o.textContent)).toEqual(['ORD-2026-007', 'Sin nombre']));
  });
});

describe('líneas de pedido', () => {
  it('agrega el producto que se toca entre dos iguales', async () => {
    renderWithQuery(
      <ToastProvider>
        <PermissionProvider
          value={{ apiName: 'Order', canRead: true, canCreate: true, canEdit: true, canDelete: true, profile: 'user', grants: ['orders:edit'] }}
        >
          <OrderItemCreateButton orderId="o1" lookupOptions={twins('Yerba')} />
        </PermissionProvider>
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Agregar producto a este pedido' }));
    fireEvent.focus(input());
    fireEvent.mouseDown(options()[0]!);
    fireEvent.click(screen.getByTestId('order-item-create-submit'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body as string).productId).toBe('id-A');
  });
});

describe('filtros', () => {
  it('no ofrece lo que la persona no puede ver y elige por identificador entre iguales', () => {
    const onChange = vi.fn();
    renderWithQuery(
      <FilterPanel
        fields={[field]}
        criteria={[{ id: 'c1', field: 'customerId', operator: '__eq', value: '' }]}
        onChange={onChange}
        onApply={() => {}}
        onClearAll={() => {}}
        onClose={() => {}}
        logicMode="and"
        onLogicModeChange={() => {}}
        customLogic=""
        onCustomLogicChange={() => {}}
        logicEditorOpen={false}
        onLogicEditorOpen={() => {}}
        onLogicEditorClose={() => {}}
        triggerRef={{ current: document.body as HTMLButtonElement }}
        lookupOptions={{
          customerId: [...twins('Ana'), { value: 'id-X', label: 'No tenés permiso para verlo', unresolved: true } as never],
        }}
      />,
    );
    const select = screen.getByRole('combobox', { name: 'Valor de Cliente' }) as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['', 'id-A', 'id-B']);
    fireEvent.change(select, { target: { value: 'id-B' } });
    expect(onChange.mock.calls[0]![0][0].value).toBe('id-B');
  });
});
