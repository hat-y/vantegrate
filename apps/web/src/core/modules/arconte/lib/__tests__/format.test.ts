import { describe, expect, it } from 'vitest';
import { dmyToIso, formatMoney, formatNumber, formatSize, maskDate, parseAmount } from '../format';

describe('Argentine formatting', () => {
  it('formats and parses amounts in both directions', () => {
    expect(formatNumber('2960224.5')).toBe('2.960.224,50');
    expect(formatNumber(-0.004)).toBe('0,00');
    expect(formatNumber(40, 2, 4)).toBe('40,00');
    expect(formatNumber('1.5', 2, 4)).toBe('1,50');
    expect(formatNumber('')).toBe('');
    expect(parseAmount('2.960.224,50')).toBe(2960224.5);
    expect(parseAmount('45.000')).toBe(45000);
    expect(parseAmount(' ')).toBeNull();
    expect(parseAmount('12abc')).toBeNull();
    expect(formatMoney('1240', 'USD')).toBe('US$ 1.240,00');
    expect(formatMoney('10', 'EUR')).toBe('EUR 10,00');
    expect(formatMoney('10')).toBe('$ 10,00');
    expect(formatMoney(undefined)).toBe('');
  });

  it('masks dates while typing and only accepts real calendar dates', () => {
    expect(maskDate('02062026')).toBe('02/06/2026');
    expect(maskDate('0206')).toBe('02/06');
    expect(maskDate('02/06/20269999')).toBe('02/06/2026');
    expect(dmyToIso('02/06/2026')).toBe('2026-06-02');
    expect(dmyToIso('29/02/2024')).toBe('2024-02-29');
    expect(dmyToIso('29/02/2026')).toBeNull();
    expect(dmyToIso('2/6/2026')).toBeNull();
  });

  it('shows sizes like the API does, rounding up', () => {
    expect(formatSize(842 * 1024)).toBe('842 KB');
    expect(formatSize(4 * 1024 * 1024 + 1)).toBe('4,1 MB');
    expect(formatSize(5 * 1024 * 1024 + 300 * 1024)).toBe('5,3 MB');
  });
});
