// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import DataTable, {
  DataTablePagination,
  computeTableMinWidth,
  nextSortState,
  type DataTableColumn,
  type DataTableSort,
} from '@/core/components/ui/DataTable';

interface Item {
  id: string;
  name: string;
  amount: number;
  exportable: boolean;
}

const ITEMS: Item[] = [
  { id: '1', name: 'Proveedor Alfa', amount: 1500, exportable: true },
  { id: '2', name: 'Proveedor Beta', amount: 3200, exportable: false },
];

const COLUMNS: DataTableColumn<Item>[] = [
  { key: 'name', header: 'Proveedor', minWidth: 200, sortable: true, cell: (r) => r.name },
  {
    key: 'amount',
    header: 'Total',
    width: 148,
    align: 'right',
    sortable: true,
    cell: (r) => `$ ${r.amount}`,
  },
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DataTable', () => {
  it('computes a guaranteed minWidth including elastic columns and selection', () => {
    expect(computeTableMinWidth(COLUMNS, false)).toBe(348);
    expect(computeTableMinWidth(COLUMNS, true)).toBe(392);
  });

  it('cycles sort state asc -> desc -> null and updates aria-sort', () => {
    let current: DataTableSort | null = null;
    const onSortChange = vi.fn((next: DataTableSort | null) => {
      current = next;
    });

    const { rerender } = render(
      <DataTable
        rows={ITEMS}
        columns={COLUMNS}
        rowKey={(r) => r.id}
        ariaLabel="Tabla de prueba"
        sort={current}
        onSortChange={onSortChange}
      />,
    );

    const btn = screen.getByRole('button', { name: 'Proveedor' });
    expect(btn.closest('th')?.getAttribute('aria-sort')).toBe('none');

    fireEvent.click(btn);
    expect(onSortChange).toHaveBeenLastCalledWith({ key: 'name', direction: 'asc' });
    rerender(
      <DataTable
        rows={ITEMS}
        columns={COLUMNS}
        rowKey={(r) => r.id}
        ariaLabel="Tabla de prueba"
        sort={current}
        onSortChange={onSortChange}
      />,
    );
    expect(screen.getByRole('button', { name: 'Proveedor' }).closest('th')?.getAttribute('aria-sort')).toBe('ascending');

    fireEvent.click(screen.getByRole('button', { name: 'Proveedor' }));
    expect(onSortChange).toHaveBeenLastCalledWith({ key: 'name', direction: 'desc' });
    rerender(
      <DataTable
        rows={ITEMS}
        columns={COLUMNS}
        rowKey={(r) => r.id}
        ariaLabel="Tabla de prueba"
        sort={current}
        onSortChange={onSortChange}
      />,
    );
    expect(screen.getByRole('button', { name: 'Proveedor' }).closest('th')?.getAttribute('aria-sort')).toBe('descending');

    fireEvent.click(screen.getByRole('button', { name: 'Proveedor' }));
    expect(onSortChange).toHaveBeenLastCalledWith(null);
    expect(nextSortState({ key: 'name', direction: 'desc' }, 'name')).toBeNull();
  });

  it('respects isRowSelectable for checkboxes and select-all', () => {
    const onToggleRow = vi.fn();
    const onToggleAll = vi.fn();
    render(
      <DataTable
        rows={ITEMS}
        columns={COLUMNS}
        rowKey={(r) => r.id}
        ariaLabel="Tabla seleccionable"
        selection={{
          selectedIds: new Set(),
          onToggleRow,
          onToggleAll,
          isRowSelectable: (r) => r.exportable,
          selectAllLabel: 'Todos',
          selectRowLabel: (r) => `Fila ${r.name}`,
        }}
      />,
    );

    expect(screen.getByRole('checkbox', { name: 'Fila Proveedor Alfa' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Fila Proveedor Beta' })).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Todos' }));
    expect(onToggleAll).toHaveBeenCalledWith(true);
  });

  it('switches to mobile cards when container width drops below cardBreakpoint', () => {
    let cb: ResizeObserverCallback | null = null;
    class FakeResizeObserver {
      constructor(fn: ResizeObserverCallback) {
        cb = fn;
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);

    const { container } = render(
      <DataTable
        rows={ITEMS}
        columns={COLUMNS}
        rowKey={(r) => r.id}
        ariaLabel="Tabla responsiva"
      />,
    );

    expect(screen.getByRole('table')).toBeTruthy();
    const root = container.firstElementChild as HTMLElement;
    Object.defineProperty(root, 'clientWidth', { configurable: true, value: 390 });
    act(() => {
      cb?.([], {} as ResizeObserver);
    });

    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByTestId('data-table-cards')).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('paginates with configurable page sizes', () => {
    const onPageChange = vi.fn();
    const onPageSizeChange = vi.fn();
    render(
      <DataTablePagination
        page={2}
        pageSize={20}
        total={55}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
        itemLabel="documentos"
      />,
    );

    expect(screen.getByText('Mostrando 21–40 de 55 documentos')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(onPageChange).toHaveBeenCalledWith(3);
    fireEvent.change(screen.getByTestId('data-table-page-size'), { target: { value: '50' } });
    expect(onPageSizeChange).toHaveBeenCalledWith(50);
  });
});
