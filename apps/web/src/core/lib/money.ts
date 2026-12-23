/**
 * Amounts of an order, always with their currency (T23). Integer cents in, text out: the cents are
 * never divided into a float, and amounts of different currencies are never added.
 */
const SYMBOLS: Record<string, string> = { ARS: '$', USD: 'US$' };
const WORDS: Record<string, string> = { ARS: 'pesos', USD: 'dólares' };

export const currencyWord = (currency: string): string => WORDS[currency] ?? currency;

export function formatCents(cents: number, currency?: string | null): string {
  const whole = Math.abs(Math.trunc(cents));
  const units = Math.floor(whole / 100).toLocaleString('es-AR');
  const text = `${units},${String(whole % 100).padStart(2, '0')}`;
  const prefix = currency ? `${SYMBOLS[currency] ?? currency} ` : '';
  return `${cents < 0 ? '-' : ''}${prefix}${text}`;
}

/** Why products of another currency cannot go into an order that already holds these. */
export function otherCurrencyReason(inOrder: ReadonlyArray<string>): string | undefined {
  const [first, ...more] = inOrder;
  if (!first) return undefined;
  if (more.length > 0) {
    return `Este pedido tiene productos en ${inOrder.map(currencyWord).join(' y en ')}. No se le pueden agregar más: hacé otro pedido.`;
  }
  const other = first === 'ARS' ? 'dólares' : first === 'USD' ? 'pesos' : 'otra moneda';
  return `Este pedido es en ${currencyWord(first)}. Para vender en ${other}, hacé otro pedido.`;
}

/** Whether a product of `currency` cannot go with these; one without a known currency is left to the server. */
export function currencyBlocked(currency: string | undefined, inOrder: ReadonlyArray<string>): boolean {
  return Boolean(currency) && inOrder.some((other) => other !== currency);
}
