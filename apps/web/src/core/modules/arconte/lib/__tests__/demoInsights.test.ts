import { describe, expect, it } from 'vitest';
import { demoInsights } from '../demoInsights';
import { SUPPLIERS } from '../purchasePrices';

function sum(slices: { total: number }[]): number {
  return slices.reduce((total, slice) => total + slice.total, 0);
}

describe('demo insights', () => {
  it('keeps the cards, the donut and the channels on the same total', () => {
    for (const days of [30, 60, 90, 365]) {
      const data = demoInsights(days);
      expect(sum(data.series)).toBe(data.received);
      expect(sum(data.byStatus)).toBe(data.received);
      expect(sum(data.bySource)).toBe(data.received);
      expect(data.series.at(-1)?.key).toBe('2026-12-10');
      expect(data.received).toBeGreaterThan(0);
    }
  });

  it('adds Norte at 90 days and Oeste only on the year, matching the invoices', () => {
    const names = (days: number) => demoInsights(days).topSuppliers.map((row) => row.key);
    expect(names(30)).toContain(SUPPLIERS.litoral.name);
    expect(names(30)).not.toContain(SUPPLIERS.norte.name);
    expect(names(90)).toContain(SUPPLIERS.norte.name);
    expect(names(90)).not.toContain(SUPPLIERS.oeste.name);
    expect(names(365)).toContain(SUPPLIERS.oeste.name);
    expect(demoInsights(365).granularity).toBe('week');
    expect(demoInsights(30).received).toBeLessThan(demoInsights(90).received);
    expect(demoInsights(90).received).toBeLessThan(demoInsights(365).received);
  });
});
