// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { BarList } from '../BarList';

afterEach(cleanup);

const BARS = [
  { key: 'a', label: 'Arconte', value: 60, detail: '60 % · 3 usos', amount: 'US$ 6,00' },
  { key: 's', label: 'Sellium', value: 20, detail: '20 %', amount: 'US$ 2,00', note: '1 uso' },
];

const widths = (list: HTMLElement) => Array.from(list.querySelectorAll('i')).map((i) => i.style.width);

describe('BarList', () => {
  it('names the list and shows every text of each bar, scaled to the largest one', () => {
    render(<BarList label="Gasto por app" bars={BARS} />);
    const list = screen.getByRole('list', { name: 'Gasto por app' });
    const [first, second] = within(list).getAllByRole('listitem');
    expect(first.textContent).toBe('Arconte60 % · 3 usosUS$ 6,00');
    expect(second.textContent).toBe('Sellium20 %US$ 2,00');
    expect(widths(list)).toEqual(['100%', `${(20 / 60) * 100}%`]);
  });

  it('draws against a given total, so the bar says which part of it each one is', () => {
    render(<BarList label="Gasto por app" bars={BARS} max={80} layout="above" />);
    const list = screen.getByRole('list', { name: 'Gasto por app' });
    expect(widths(list)).toEqual(['75%', '25%']);
    expect(within(list).getByText('1 uso')).toBeTruthy();
  });

  it.each(['beside', 'above'] as const)('paints a bar with its own colour and the rest as before (%s)', (layout) => {
    const { container } = render(
      <BarList
        label="Estados"
        layout={layout}
        bars={[
          { key: 'a', label: 'Error', value: 2, tone: 'bg-status-danger' },
          { key: 'b', label: 'Otro', value: 1 },
        ]}
      />,
    );
    const [own, plain] = [...container.querySelectorAll('i')].map((i) => i.className);
    expect(own).toBe('block h-full rounded-full bg-status-danger');
    expect(plain).toBe('block h-full rounded-full bg-primary');
  });

  it('draws nothing for zero and a visible sliver for a small value', () => {
    const { container } = render(
      <BarList
        label="Correos"
        bars={[
          { key: 'a', label: 'Entraron', value: 1000 },
          { key: 'b', label: 'Con error', value: 1 },
          { key: 'c', label: 'Sin adjuntos', value: 0 },
        ]}
      />,
    );
    expect([...container.querySelectorAll<HTMLElement>('i')].map((bar) => parseFloat(bar.style.width))).toEqual([100, 2, 0]);
  });
});
