import { describe, expect, it } from 'vitest';
import { purchaseWorkbookXml } from '../purchaseWorkbook';
import {
  PRICE_LINES,
  SUPPLIERS,
  articleRows,
  linesInWindow,
  priceCoverage,
  supplierRows,
  widestGap,
  windowStart,
} from '../purchasePrices';

const asado = (days: number) => articleRows(linesInWindow(days)).find((row) => row.article === 'Asado');

describe('purchase price base', () => {
  it('keeps the period windows on the demo snapshot, independent of the clock', () => {
    expect(windowStart(30)).toBe('2026-11-11');
    expect(windowStart(60)).toBe('2026-10-12');
    expect(windowStart(90)).toBe('2026-09-12');
    expect(windowStart(365)).toBe('2025-12-11');
  });

  it('says who they buy the most meat from, and who charges the most for asado this month', () => {
    const rows = supplierRows(linesInWindow(30));
    expect(rows.map((row) => row.supplier)).toEqual([
      SUPPLIERS.litoral.name,
      SUPPLIERS.pampeanas.name,
      SUPPLIERS.avicola.name,
      SUPPLIERS.austral.name,
    ]);
    expect(rows[0].kg).toBe(1370);
    expect(rows[0].cuts.slice(0, 3)).toEqual(['Asado', 'Carne picada especial', 'Nalga']);

    const cut = asado(30);
    expect(cut?.maxSupplier).toBe(SUPPLIERS.austral.name);
    expect(cut?.maxPrice).toBe(12180);
    expect(cut?.minSupplier).toBe(SUPPLIERS.litoral.name);
    expect(cut?.minPrice).toBe(10970);
    expect(cut?.kg).toBe(640);
  });

  it('moves the widest gap when an older invoice enters the period', () => {
    expect(widestGap(articleRows(linesInWindow(30)))?.article).toBe('Pollo entero');
    expect(widestGap(articleRows(linesInWindow(30)))?.spreadPct).toBeCloseTo(14.076, 2);

    const quarter = asado(90);
    expect(quarter?.maxSupplier).toBe(SUPPLIERS.norte.name);
    expect(quarter?.maxPrice).toBe(13200);
    expect(widestGap(articleRows(linesInWindow(90)))?.article).toBe('Asado');

    const year = asado(365);
    expect(year?.maxSupplier).toBe(SUPPLIERS.oeste.name);
    expect(year?.maxPrice).toBe(14800);
    expect(linesInWindow(30).some((line) => line.supplier === SUPPLIERS.oeste.name)).toBe(false);
    expect(linesInWindow(90).some((line) => line.supplier === SUPPLIERS.norte.name)).toBe(true);
    expect(linesInWindow(90).some((line) => line.supplier === SUPPLIERS.oeste.name)).toBe(false);
  });

  it('exports the whole history, including invoices outside the month on screen', () => {
    const xml = purchaseWorkbookXml(PRICE_LINES);
    expect(priceCoverage(PRICE_LINES).invoices).toBe(18);
    expect(xml).toContain('ss:Name="Resumen"');
    expect(xml).toContain('ss:Name="Comparación"');
    expect(xml).toContain('ss:Name="Historial"');
    expect(xml).toContain('CLISA');
    expect(xml).toContain(SUPPLIERS.norte.name);
    expect(xml).toContain(SUPPLIERS.oeste.name);
    expect(xml).toContain('>14800<');
    expect(xml).not.toContain('A & B');

    const hostile = purchaseWorkbookXml([
      {
        ...PRICE_LINES[0],
        supplier: 'A & B',
        article: 'Asado <test>',
      },
    ]);
    expect(hostile).toContain('A &amp; B');
    expect(hostile).toContain('Asado &lt;test&gt;');
    expect(hostile).not.toContain('Asado <test>');
  });
});
