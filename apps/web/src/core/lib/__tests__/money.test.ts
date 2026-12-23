import { describe, expect, it } from 'vitest';
import { formatCents, otherCurrencyReason } from '../money';

describe('formatCents', () => {
  it.each([
    [129950, 'ARS', '$ 1.299,50'],
    [2000, 'USD', 'US$ 20,00'],
    [5, 'USD', 'US$ 0,05'],
    [0, 'ARS', '$ 0,00'],
    [-150, 'ARS', '-$ 1,50'],
    [123456789012, 'USD', 'US$ 1.234.567.890,12'],
    [100, 'EUR', 'EUR 1,00'],
    [100, undefined, '1,00'],
  ])('%s cents of %s is %s', (cents, currency, out) => {
    expect(formatCents(cents, currency)).toBe(out);
  });
});

describe('otherCurrencyReason', () => {
  it('says which currency the order is in and what to do', () => {
    expect(otherCurrencyReason(['ARS'])).toBe('Este pedido es en pesos. Para vender en dólares, hacé otro pedido.');
    expect(otherCurrencyReason(['USD'])).toBe('Este pedido es en dólares. Para vender en pesos, hacé otro pedido.');
    expect(otherCurrencyReason(['ARS', 'USD'])).toBe(
      'Este pedido tiene productos en pesos y en dólares. No se le pueden agregar más: hacé otro pedido.',
    );
    expect(otherCurrencyReason([])).toBeUndefined();
  });
});
