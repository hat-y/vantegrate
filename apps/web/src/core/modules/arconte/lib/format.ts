/** Formatting and parsing of the Argentine presentation (dd/mm/aaaa, 1.234,56). Pure functions. */

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** `1234567.5` → `1.234.567,50` (`min`..`max` decimals). Empty for a missing or invalid value. */
export function formatNumber(
  value: number | string | null | undefined,
  min = 2,
  max = 2,
): string {
  if (value === null || value === undefined || value === '') return '';
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return '';
  const fixed = Math.abs(n).toFixed(max);
  let [int, frac = ''] = fixed.split('.');
  while (frac.length > min && frac.endsWith('0')) frac = frac.slice(0, -1);
  int = int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const sign = n < 0 && Number(fixed) !== 0 ? '-' : '';
  return `${sign}${int}${frac ? `,${frac}` : ''}`;
}

/** `1.234,56` → `1234.56`; `null` when it is blank or not a number. */
export function parseAmount(text: string | null | undefined): number | null {
  if (text === null || text === undefined) return null;
  const s = String(text).trim();
  if (!s) return null;
  if (!/^-?[\d.]*,?\d*$/.test(s)) return null;
  const n = Number.parseFloat(s.replace(/\./g, '').replace(',', '.'));
  return Number.isNaN(n) ? null : n;
}

const CURRENCY_PREFIX: Record<string, string> = { ARS: '$ ', USD: 'US$ ' };

/** The key the API gives the amounts of documents without a currency. */
export const NO_CURRENCY = 'Sin moneda';

/** `$ 2.960.224,50`, `US$ 1.240,00` or `EUR 10,00`; a missing currency is never taken as pesos. */
export function formatMoney(value: number | string | null | undefined, currency?: string | null): string {
  const text = formatNumber(value, 2, 2);
  if (!text || !currency) return text;
  if (currency === NO_CURRENCY) return `${text} · ${NO_CURRENCY}`;
  const cur = currency.toUpperCase();
  return `${CURRENCY_PREFIX[cur] ?? `${cur} `}${text}`;
}

/**
 * The total of a document in a list: a credit note subtracts, whatever its stored sign. A currency
 * the person may not read is left unsaid instead of reported as missing.
 */
export function formatDocumentTotal(
  doc: { totalAmount?: string; currency?: string; documentType?: string },
  currencyHidden: boolean,
): string {
  const credit = doc.documentType === 'NotaCredito';
  const total = credit ? Math.abs(Number(doc.totalAmount)) : doc.totalAmount;
  const text = formatMoney(total, doc.currency || (currencyHidden ? '' : NO_CURRENCY));
  return text && credit ? `− ${text}` : text;
}

/** `2026-06-02` → `02/06/2026`. */
export function isoToDmy(iso: string | null | undefined): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

/** Keeps digits and inserts the slashes while typing: `02062026` → `02/06/2026`. */
export function maskDate(value: string): string {
  const d = value.replace(/\D/g, '').slice(0, 8);
  if (d.length > 4) return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
  if (d.length > 2) return `${d.slice(0, 2)}/${d.slice(2)}`;
  return d;
}

/** `02/06/2026` → `2026-06-02`; `null` when it is not a real calendar date. */
export function dmyToIso(text: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = Number(m[3]);
  const d = new Date(year, month - 1, day);
  const real = d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day;
  return real ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

/** `2026-06-12T16:05:00Z` → `12/06/2026 16:05` (local time). */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const BUSINESS_DATE = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

/** The day an instant happened in Buenos Aires, `dd/mm/aaaa`; calendar dates take `isoToDmy`. */
export function formatBusinessDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : BUSINESS_DATE.format(d);
}

/** `842 KB`, `2,4 MB` (rounded up like the API, so a file over the limit never shows "4,0 MB"). */
export function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const tenths = Math.ceil((bytes * 10) / (1024 * 1024));
  return `${Math.floor(tenths / 10)},${tenths % 10} MB`;
}

/** `4200` ms → `4,2 s`. */
export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
}

/** Folds case and accents for the search. */
export function fold(s: string | null | undefined): string {
  return String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}
