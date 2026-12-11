/**
 * Answers the demo chat from the purchase-price fixture. No model: the numbers are the
 * same invoices on the screen, so it cannot invent a price.
 */

import { formatMoney, formatNumber } from './format';
import {
  PRICE_CURRENCY,
  articleRows,
  linesInWindow,
  potentialSavings,
  supplierRows,
  widestGap,
} from './purchasePrices';

function pesos(value: number): string {
  return formatMoney(Math.round(value), PRICE_CURRENCY).replace(/,\d\d$/, '');
}

function articleAnswer(article: string): string | null {
  const row = articleRows(linesInWindow(30)).find((item) => item.article.toLowerCase() === article);
  if (!row) return null;
  if (row.suppliers < 2) {
    return `${row.article}: un solo proveedor, ${row.minSupplier}, a ${pesos(row.minPrice)} por ${row.unit}.`;
  }
  return `${row.article}: ${row.maxSupplier} lo tiene a ${pesos(row.maxPrice)} y ${row.minSupplier} a ${pesos(row.minPrice)}. La brecha es ${formatNumber(row.spreadPct, 1, 1)}%.`;
}

/** A short answer in Spanish for the mock dock. */
export function answerDemoChat(text: string): string {
  const q = text.toLowerCase();
  const month = linesInWindow(30);
  const rows = articleRows(month);
  const suppliers = supplierRows(month);
  const asado = rows.find((row) => row.article === 'Asado');
  const gap = widestGap(rows);

  if (/ahorr/.test(q)) {
    return `En los últimos 30 días hay ${pesos(potentialSavings(month))} de ahorro potencial, si cada compra se hubiera hecho al precio más bajo.`;
  }

  const named = rows.find((row) => q.includes(row.article.toLowerCase()));
  if (named) {
    const answer = articleAnswer(named.article);
    if (answer) return answer;
  }

  if (/pollo|brecha/.test(q) && gap) {
    return `La mayor brecha del mes es ${gap.article}: ${gap.maxSupplier} a ${pesos(gap.maxPrice)}, ${formatNumber(gap.spreadPct, 1, 1)}% por encima de ${gap.minSupplier} (${pesos(gap.minPrice)}).`;
  }

  const supplier = suppliers.find((row) => q.includes(row.supplier.toLowerCase().split(' ')[0]));
  if (supplier) {
    return `A ${supplier.supplier} le compraron ${pesos(supplier.spend)}. Lo que más mueven: ${supplier.cuts.slice(0, 3).join(', ')}.`;
  }

  if (asado && /caro|precio|carne|compr/.test(q)) {
    return `En el asado, el más caro del mes es ${asado.maxSupplier} a ${pesos(asado.maxPrice)}. El más barato es ${asado.minSupplier} a ${pesos(asado.minPrice)}.`;
  }

  const top = suppliers[0];
  return top
    ? `En 30 días le compran más a ${top.supplier}. En el asado el más caro es ${asado?.maxSupplier ?? 'Austral'} a ${pesos(asado?.maxPrice ?? 0)}. La mayor brecha es ${gap?.article ?? 'pollo entero'}.`
    : 'No tengo facturas de este período en la base.';
}
