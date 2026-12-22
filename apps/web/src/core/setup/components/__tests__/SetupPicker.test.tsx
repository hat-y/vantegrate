// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { SetupPicker } from '../ui';

afterEach(cleanup);

it('on a phone, a search that leaves the open item out never shows another one as chosen', () => {
  const items = [
    { id: 'orders', label: 'Pedido' },
    { id: 'products', label: 'Producto' },
  ];
  const { rerender } = render(<SetupPicker id="p" label="Objetos" items={items} value="orders" onChange={vi.fn()} />);
  const select = screen.getByRole('combobox', { name: 'Objetos' }) as HTMLSelectElement;
  expect(select.selectedOptions[0].textContent).toBe('Pedido');
  rerender(<SetupPicker id="p" label="Objetos" items={items.slice(1)} value="orders" onChange={vi.fn()} />);
  expect(select.selectedOptions[0].textContent).toBe('Hay 1 resultado: elegilo acá');
});
