/**
 * Full Excel download of the purchase-price base. SpreadsheetML (one XML file, opened by Excel)
 * so the demo does not add a dependency. The file is the whole history, not the period on screen.
 */

import { isoToDmy } from './format';
import {
  AS_OF,
  BUYER,
  PRICE_LINES,
  articleRows,
  changePct,
  latestQuotes,
  lineTotal,
  previousLine,
  type PriceLine,
} from './purchasePrices';

export const WORKBOOK_FILENAME = `CLISA-precios-compra-${AS_OF}.xls`;

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

type Cell = string | number | null;

function sheet(name: string, rows: Cell[][]): string {
  const body = rows
    .map((row) => {
      const cells = row
        .map((value) => {
          if (value === null || value === '') return '<Cell/>';
          if (typeof value === 'number') return `<Cell><Data ss:Type="Number">${value}</Data></Cell>`;
          return `<Cell><Data ss:Type="String">${escapeXml(value)}</Data></Cell>`;
        })
        .join('');
      return `<Row>${cells}</Row>`;
    })
    .join('');
  return `<Worksheet ss:Name="${escapeXml(name)}"><Table>${body}</Table></Worksheet>`;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Three sheets: one row per article, one per supplier quote, and every invoice line. */
export function purchaseWorkbookXml(lines: readonly PriceLine[] = PRICE_LINES): string {
  const note = `Precios de compra ${BUYER}`;
  const articles = articleRows(lines);

  const summary: Cell[][] = [
    [note],
    [
      'Artículo',
      'Rubro',
      'Unidad',
      'Proveedores',
      'Kg',
      'Gasto ARS',
      'Precio más bajo',
      'Proveedor más barato',
      'Fecha más barato',
      'Precio más alto',
      'Proveedor más caro',
      'Fecha más caro',
      'Brecha %',
    ],
    ...articles.map((row) => [
      row.article,
      row.category,
      'kg',
      row.suppliers,
      row.kg,
      row.spend,
      row.minPrice,
      row.minSupplier,
      isoToDmy(row.minDate),
      row.maxPrice,
      row.maxSupplier,
      isoToDmy(row.maxDate),
      row.suppliers >= 2 ? round1(row.spreadPct) : 0,
    ]),
  ];

  const comparison: Cell[][] = [
    [note],
    [
      'Artículo',
      'Rubro',
      'Proveedor',
      'CUIT',
      'Último precio ARS',
      'Fecha',
      'Comprobante',
      'Kg en el historial',
      'Gasto ARS',
      'Variación % vs factura anterior',
    ],
  ];
  for (const row of articles) {
    const ofArticle = lines.filter((line) => line.article === row.article);
    for (const quote of latestQuotes(ofArticle)) {
      const history = ofArticle.filter((line) => line.supplier === quote.supplier);
      const previous = previousLine(quote, lines);
      const delta = previous ? changePct(quote.unitPrice, previous.unitPrice) : null;
      comparison.push([
        row.article,
        row.category,
        quote.supplier,
        quote.supplierTaxId,
        quote.unitPrice,
        isoToDmy(quote.issuedOn),
        quote.invoice,
        history.reduce((sum, line) => sum + line.qtyKg, 0),
        history.reduce((sum, line) => sum + lineTotal(line), 0),
        delta === null ? null : round1(delta),
      ]);
    }
  }

  const history: Cell[][] = [
    [note],
    [
      'Fecha',
      'Comprobante',
      'Proveedor',
      'CUIT',
      'Artículo',
      'Rubro',
      'Cantidad kg',
      'Precio unitario ARS',
      'Importe ARS',
    ],
    ...[...lines]
      .sort((a, b) => a.issuedOn.localeCompare(b.issuedOn) || a.invoice.localeCompare(b.invoice) || a.article.localeCompare(b.article, 'es'))
      .map((line) => [
        isoToDmy(line.issuedOn),
        line.invoice,
        line.supplier,
        line.supplierTaxId,
        line.article,
        line.category,
        line.qtyKg,
        line.unitPrice,
        lineTotal(line),
      ]),
  ];

  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<?mso-application progid="Excel.Sheet"?>' +
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet" xmlns:html="http://www.w3.org/TR/REC-html40">' +
    sheet('Resumen', summary) +
    sheet('Comparación', comparison) +
    sheet('Historial', history) +
    '</Workbook>'
  );
}

/** Downloads the whole base. The period on screen does not limit the file. */
export function downloadPurchaseWorkbook(): void {
  const blob = new Blob([`\uFEFF${purchaseWorkbookXml(PRICE_LINES)}`], {
    type: 'application/vnd.ms-excel;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = WORKBOOK_FILENAME;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
