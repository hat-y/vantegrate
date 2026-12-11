// @vitest-environment jsdom
// Precios de compra, seen from the outside: the month's dearest supplier, the cut list of the
// supplier they buy the most from, the year view, and the Excel file of the whole history.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import PurchasePricesPanel from '../PurchasePricesPanel';
import { WORKBOOK_FILENAME } from '../../lib/purchaseWorkbook';
import { SUPPLIERS } from '../../lib/purchasePrices';
import { renderWithProviders } from './kit';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Precios de compra', () => {
  it('shows who is most expensive this month and which cuts the main supplier sells', () => {
    renderWithProviders(<PurchasePricesPanel days={30} />);

    expect(screen.getByRole('img', { name: /Precios de Asado por proveedor/ }).getAttribute('aria-label')).toContain(
      '12.180',
    );
    expect(screen.getByRole('img', { name: /Evolución de Asado/ })).toBeTruthy();

    const gap = screen.getByTestId('price-gap');
    expect(gap.textContent).toContain('Pollo entero');
    expect(gap.textContent).toContain('14,1%');
    expect(gap.textContent).toContain(SUPPLIERS.austral.name);
    expect(gap.textContent).toContain(SUPPLIERS.avicola.name);

    const asado = screen.getByTestId('price-article-Asado');
    expect(asado.textContent).toContain(SUPPLIERS.austral.name);
    expect(asado.textContent).toContain('12.180,00');
    expect(asado.textContent).toContain(SUPPLIERS.litoral.name);
    expect(screen.getByText('Activos en el período')).toBeTruthy();
    expect(screen.getByText('Facturas procesadas')).toBeTruthy();
    expect(screen.getByText('Incluye historial completo · Sin consumo de hojas')).toBeTruthy();
    expect(screen.getByTestId('price-article-Pechito de cerdo').textContent).toContain('Único prov.');

    fireEvent.click(screen.getByRole('button', { name: SUPPLIERS.litoral.name }));
    const cuts = screen.getByTestId('supplier-cuts');
    expect(cuts.textContent).toContain('Asado, Carne picada especial, Nalga');
    expect(screen.queryByTestId('price-article-Pollo entero')).toBeNull();
    expect(screen.getByTestId('price-article-Asado')).toBeTruthy();
    expect(screen.getByTestId('price-article-Bolsas al vacío').textContent).toContain('u');

    fireEvent.click(screen.getByRole('columnheader', { name: 'Brecha %' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cerdo' }));
    expect(screen.queryByTestId('price-article-Asado')).toBeNull();
    expect(screen.getByTestId('price-article-Bondiola')).toBeTruthy();
  });

  it('filters by the article name and shows the dearest asado of the year', () => {
    renderWithProviders(<PurchasePricesPanel days={365} />);
    expect(screen.getByTestId('price-gap').textContent).toContain(SUPPLIERS.oeste.name);
    expect(screen.getByTestId('price-article-Asado').textContent).toContain('14.800,00');

    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar artículo' }), { target: { value: 'nalga' } });
    expect(screen.getByTestId('price-article-Nalga')).toBeTruthy();
    expect(screen.queryByTestId('price-article-Asado')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Nalga' })).toBeTruthy();
  });

  it('downloads the full workbook without asking the server', () => {
    const types: string[] = [];
    URL.createObjectURL = (blob: Blob) => {
      types.push(blob.type);
      return 'blob:precios';
    };
    URL.revokeObjectURL = () => {};
    const downloads: string[] = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function clickDownload(this: HTMLAnchorElement) {
      downloads.push(this.download);
    };
    try {
      renderWithProviders(<PurchasePricesPanel days={30} />);
      fireEvent.click(screen.getByRole('button', { name: 'Exportar Excel' }));
      expect(downloads).toEqual([WORKBOOK_FILENAME]);
      expect(types[0]).toContain('spreadsheetml.sheet');
      expect(within(screen.getByTestId('price-gap')).getByText('Pollo entero')).toBeTruthy();
    } finally {
      HTMLAnchorElement.prototype.click = click;
    }
  });
});
