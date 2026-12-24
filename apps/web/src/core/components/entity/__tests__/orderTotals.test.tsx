// @vitest-environment jsdom
// T23: every amount of an order shows its currency; a mixed old order shows one total per currency.
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import OrderTotals from '../OrderTotals';

afterEach(cleanup);

const show = (totals: Array<{ currency: string; totalCents: number }>) =>
  totals.length > 0 ? render(<OrderTotals totals={totals} />) : render(<></>);
const totals = () => within(screen.getByRole('group', { name: 'Total del pedido' }));

describe('the total of an order', () => {
  it('says its currency', () => {
    show([{ currency: 'USD', totalCents: 4000 }]);
    expect(totals().getByText('US$ 40,00')).toBeTruthy();
    expect(screen.queryByText(/mezcla monedas/)).toBeNull();
  });

  it('a mixed order shows one total per currency and says why', () => {
    show([
      { currency: 'ARS', totalCents: 300000 },
      { currency: 'USD', totalCents: 4000 },
    ]);
    expect(totals().getByText('$ 3.000,00')).toBeTruthy();
    expect(totals().getByText('US$ 40,00')).toBeTruthy();
    expect(totals().getByText('Este pedido mezcla monedas: cada total va por separado y no se suman.')).toBeTruthy();
    expect(totals().queryByText(/^0/)).toBeNull();
  });
});
