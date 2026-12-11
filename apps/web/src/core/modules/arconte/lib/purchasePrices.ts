/**
 * Purchase-price base for the CLISA demo on Estadísticas.
 *
 * The screen CLISA asked for is a database of every article and supplier, built from processed
 * invoices: who they buy from, which cuts, and who is most expensive. This fixture stands in for
 * that aggregation (the invoices are not in the tenant yet). The window ends on `AS_OF`, so the
 * period selector stays populated after the demo day. Replace it with the approved invoice lines.
 */

export type PriceCategory = 'Vacuno' | 'Cerdo' | 'Aviar' | 'Insumos' | 'Limpieza';
export type PriceUnit = 'kg' | 'u' | 'l';

export interface PriceLine {
  article: string;
  category: PriceCategory;
  unit: PriceUnit;
  supplier: string;
  supplierTaxId: string;
  invoice: string;
  /** Invoice date, `YYYY-MM-DD`. */
  issuedOn: string;
  /** Quantity in `unit` (kg, units or liters). */
  qty: number;
  /** ARS per `unit`, whole pesos. */
  unitPrice: number;
}

export const BUYER = 'CLISA';
export const AS_OF = '2026-12-10';
export const PRICE_CURRENCY = 'ARS';

interface SupplierRef {
  name: string;
  taxId: string;
}

export const SUPPLIERS = {
  litoral: { name: 'Frigorífico del Litoral S.A.', taxId: '30-71452890-0' },
  pampeanas: { name: 'Carnes Pampeanas S.R.L.', taxId: '30-69811204-9' },
  austral: { name: 'Distribuidora Austral de Carnes S.A.', taxId: '30-70554321-2' },
  avicola: { name: 'Avícola del Centro S.A.', taxId: '30-68110447-6' },
  norte: { name: 'Frigorífico Norte S.R.L.', taxId: '30-65443321-2' },
  oeste: { name: 'Carnicería del Oeste S.R.L.', taxId: '30-67221890-6' },
} as const satisfies Record<string, SupplierRef>;

type Item = [article: string, category: PriceCategory, qty: number, unitPrice: number, unit?: PriceUnit];

function invoice(supplier: SupplierRef, issuedOn: string, number: string, items: Item[]): PriceLine[] {
  return items.map(([article, category, qty, unitPrice, unit = 'kg']) => ({
    article,
    category,
    unit,
    supplier: supplier.name,
    supplierTaxId: supplier.taxId,
    invoice: number,
    issuedOn,
    qty,
    unitPrice,
  }));
}

const L = SUPPLIERS.litoral;
const P = SUPPLIERS.pampeanas;
const A = SUPPLIERS.austral;
const V = SUPPLIERS.avicola;
const N = SUPPLIERS.norte;
const O = SUPPLIERS.oeste;

export const PRICE_LINES: PriceLine[] = [
  ...invoice(L, '2026-12-08', 'FC A 0004-00022881', [
    ['Asado', 'Vacuno', 180, 10970],
    ['Vacío', 'Vacuno', 70, 12840],
    ['Nalga', 'Vacuno', 90, 11620],
    ['Cuadril', 'Vacuno', 60, 12110],
    ['Carne picada especial', 'Vacuno', 140, 8120],
    ['Matambre', 'Vacuno', 40, 12450],
    ['Bondiola', 'Cerdo', 55, 7890],
    ['Costillar de cerdo', 'Cerdo', 80, 6840],
    ['Bolsas al vacío', 'Insumos', 120, 890, 'u'],
  ]),
  ...invoice(P, '2026-12-08', 'FC A 0007-00015402', [
    ['Asado', 'Vacuno', 95, 11450],
    ['Vacío', 'Vacuno', 40, 13420],
    ['Nalga', 'Vacuno', 50, 12180],
    ['Carne picada especial', 'Vacuno', 110, 8480],
    ['Pollo entero', 'Aviar', 200, 3680],
    ['Pechuga de pollo', 'Aviar', 90, 6120],
    ['Pata muslo', 'Aviar', 70, 4290],
    ['Bondiola', 'Cerdo', 30, 8320],
    ['Bolsas al vacío', 'Insumos', 80, 940, 'u'],
  ]),
  ...invoice(A, '2026-12-07', 'FC A 0003-00009118', [
    ['Asado', 'Vacuno', 60, 12180],
    ['Vacío', 'Vacuno', 25, 14150],
    ['Matambre', 'Vacuno', 20, 13280],
    ['Nalga', 'Vacuno', 35, 12940],
    ['Cuadril', 'Vacuno', 28, 12860],
    ['Carne picada especial', 'Vacuno', 45, 8790],
    ['Costillar de cerdo', 'Cerdo', 40, 7210],
    ['Pechito de cerdo', 'Cerdo', 36, 6540],
    ['Pollo entero', 'Aviar', 80, 3890],
    ['Pechuga de pollo', 'Aviar', 40, 6480],
    ['Detergente industrial', 'Limpieza', 20, 2680, 'l'],
  ]),
  ...invoice(V, '2026-12-09', 'FC A 0008-00006641', [
    ['Pollo entero', 'Aviar', 260, 3410],
    ['Pechuga de pollo', 'Aviar', 120, 5740],
    ['Pata muslo', 'Aviar', 150, 3980],
    ['Detergente industrial', 'Limpieza', 50, 2460, 'l'],
  ]),
  ...invoice(L, '2026-11-20', 'FC A 0004-00022604', [
    ['Asado', 'Vacuno', 160, 10480],
    ['Vacío', 'Vacuno', 65, 12290],
    ['Nalga', 'Vacuno', 85, 11140],
    ['Cuadril', 'Vacuno', 55, 11620],
    ['Carne picada especial', 'Vacuno', 130, 7780],
    ['Matambre', 'Vacuno', 35, 11910],
    ['Bondiola', 'Cerdo', 50, 7540],
    ['Costillar de cerdo', 'Cerdo', 75, 6520],
  ]),
  ...invoice(P, '2026-11-20', 'FC A 0007-00015110', [
    ['Asado', 'Vacuno', 90, 10920],
    ['Nalga', 'Vacuno', 48, 11650],
    ['Carne picada especial', 'Vacuno', 100, 8120],
    ['Pollo entero', 'Aviar', 180, 3520],
    ['Pechuga de pollo', 'Aviar', 80, 5860],
    ['Bondiola', 'Cerdo', 28, 7980],
  ]),
  ...invoice(A, '2026-11-18', 'FC A 0003-00008990', [
    ['Asado', 'Vacuno', 55, 11640],
    ['Vacío', 'Vacuno', 22, 13580],
    ['Nalga', 'Vacuno', 30, 12390],
    ['Carne picada especial', 'Vacuno', 40, 8410],
    ['Pollo entero', 'Aviar', 70, 3720],
  ]),
  ...invoice(V, '2026-11-19', 'FC A 0008-00006402', [
    ['Pollo entero', 'Aviar', 240, 3280],
    ['Pechuga de pollo', 'Aviar', 110, 5510],
    ['Pata muslo', 'Aviar', 140, 3810],
  ]),
  ...invoice(L, '2026-10-16', 'FC A 0004-00022190', [
    ['Asado', 'Vacuno', 150, 9980],
    ['Nalga', 'Vacuno', 80, 10680],
    ['Carne picada especial', 'Vacuno', 120, 7420],
    ['Bondiola', 'Cerdo', 48, 7210],
    ['Costillar de cerdo', 'Cerdo', 70, 6190],
  ]),
  ...invoice(P, '2026-10-16', 'FC A 0007-00014855', [
    ['Asado', 'Vacuno', 85, 10410],
    ['Pollo entero', 'Aviar', 160, 3360],
    ['Pechuga de pollo', 'Aviar', 75, 5590],
  ]),
  ...invoice(A, '2026-10-15', 'FC A 0003-00008740', [
    ['Asado', 'Vacuno', 50, 11050],
    ['Vacío', 'Vacuno', 20, 12940],
    ['Nalga', 'Vacuno', 28, 11820],
  ]),
  ...invoice(V, '2026-10-14', 'FC A 0008-00006118', [
    ['Pollo entero', 'Aviar', 220, 3140],
    ['Pechuga de pollo', 'Aviar', 100, 5280],
    ['Pata muslo', 'Aviar', 130, 3640],
  ]),
  ...invoice(L, '2026-09-18', 'FC A 0004-00021802', [
    ['Asado', 'Vacuno', 140, 9420],
    ['Nalga', 'Vacuno', 75, 10110],
    ['Carne picada especial', 'Vacuno', 110, 7050],
  ]),
  ...invoice(P, '2026-09-17', 'FC A 0007-00014520', [
    ['Asado', 'Vacuno', 80, 9860],
    ['Pollo entero', 'Aviar', 150, 3190],
  ]),
  ...invoice(A, '2026-09-18', 'FC A 0003-00008411', [
    ['Asado', 'Vacuno', 48, 10480],
    ['Nalga', 'Vacuno', 25, 11240],
  ]),
  ...invoice(V, '2026-09-16', 'FC A 0008-00005880', [
    ['Pollo entero', 'Aviar', 200, 3010],
    ['Pechuga de pollo', 'Aviar', 90, 4980],
    ['Pata muslo', 'Aviar', 120, 3480],
  ]),
  ...invoice(N, '2026-09-22', 'FC A 0002-00004410', [
    ['Asado', 'Vacuno', 40, 13200],
    ['Nalga', 'Vacuno', 20, 13800],
    ['Vacío', 'Vacuno', 15, 14900],
  ]),
  ...invoice(O, '2026-06-18', 'FC A 0006-00001277', [['Asado', 'Vacuno', 30, 14800]]),
  ...invoice(O, '2025-11-04', 'FC A 0006-00000902', [['Tapa de asado', 'Vacuno', 22, 13640]]),
];

export const PRICE_CATEGORIES: PriceCategory[] = ['Vacuno', 'Cerdo', 'Aviar', 'Insumos', 'Limpieza'];

/** Inclusive start of a period of `days` ending on `AS_OF` (UTC, so the CI clock cannot move it). */
export function windowStart(days: number, asOf = AS_OF): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asOf);
  if (!match) return asOf;
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  dt.setUTCDate(dt.getUTCDate() - (days - 1));
  return dt.toISOString().slice(0, 10);
}

export function linesInWindow(
  days: number,
  lines: readonly PriceLine[] = PRICE_LINES,
  range?: { from?: string; to?: string },
): PriceLine[] {
  const from = range?.from?.trim() ?? '';
  const to = range?.to?.trim() ?? '';
  if (from || to) {
    return lines.filter((line) => (!from || line.issuedOn >= from) && (!to || line.issuedOn <= to) && line.issuedOn <= AS_OF);
  }
  if (days <= 0) return lines.filter((line) => line.issuedOn <= AS_OF);
  const start = windowStart(days);
  return lines.filter((line) => line.issuedOn >= start && line.issuedOn <= AS_OF);
}

export function lineTotal(line: PriceLine): number {
  return line.qty * line.unitPrice;
}

/** Quantity-weighted average unit price. */
export function weightedAverage(lines: readonly PriceLine[]): number {
  const qty = lines.reduce((sum, line) => sum + line.qty, 0);
  if (qty === 0) return 0;
  return lines.reduce((sum, line) => sum + line.qty * line.unitPrice, 0) / qty;
}

/** Latest invoice of each supplier, most expensive first. */
export function latestQuotes(lines: readonly PriceLine[]): PriceLine[] {
  const bySupplier = new Map<string, PriceLine>();
  for (const line of lines) {
    const current = bySupplier.get(line.supplier);
    if (!current || line.issuedOn > current.issuedOn) bySupplier.set(line.supplier, line);
  }
  return [...bySupplier.values()].sort(
    (a, b) => b.unitPrice - a.unitPrice || a.supplier.localeCompare(b.supplier, 'es'),
  );
}

export interface ArticlePrice {
  article: string;
  category: PriceCategory;
  unit: PriceUnit;
  suppliers: number;
  /** Sum of `qty` in the article's unit. `kg` is the same number, kept for the meat totals. */
  qty: number;
  kg: number;
  spend: number;
  /** Quantity-weighted average unit price in the lines that built this row. */
  avgPrice: number;
  minPrice: number;
  minSupplier: string;
  minDate: string;
  maxPrice: number;
  maxSupplier: string;
  maxDate: string;
  /** `(max - min) / min * 100` of the latest price of each supplier. 0 with a single supplier. */
  spreadPct: number;
  /**
   * Mean of each supplier's change from their first to their last invoice in these lines.
   * `null` when no supplier was bought twice.
   */
  changePct: number | null;
  lastPrice: number;
  lastSupplier: string;
  lastDate: string;
}

/** Average of each supplier's first-to-last price change inside `lines`. */
export function periodChangePct(lines: readonly PriceLine[]): number | null {
  const bySupplier = new Map<string, PriceLine[]>();
  for (const line of lines) {
    const group = bySupplier.get(line.supplier) ?? [];
    group.push(line);
    bySupplier.set(line.supplier, group);
  }
  const deltas: number[] = [];
  for (const group of bySupplier.values()) {
    const ordered = [...group].sort((a, b) => a.issuedOn.localeCompare(b.issuedOn));
    if (ordered.length < 2) continue;
    const delta = changePct(ordered[ordered.length - 1].unitPrice, ordered[0].unitPrice);
    if (delta !== null) deltas.push(delta);
  }
  if (deltas.length === 0) return null;
  return deltas.reduce((sum, delta) => sum + delta, 0) / deltas.length;
}

export function articleRows(lines: readonly PriceLine[]): ArticlePrice[] {
  const byArticle = new Map<string, PriceLine[]>();
  for (const line of lines) {
    const group = byArticle.get(line.article) ?? [];
    group.push(line);
    byArticle.set(line.article, group);
  }
  const rows: ArticlePrice[] = [];
  for (const [article, group] of byArticle) {
    const quotes = latestQuotes(group);
    const cheapest = quotes.reduce((a, b) => (a.unitPrice <= b.unitPrice ? a : b));
    const dearest = quotes.reduce((a, b) => (a.unitPrice >= b.unitPrice ? a : b));
    const last = [...group].sort((a, b) => b.issuedOn.localeCompare(a.issuedOn))[0];
    const qty = group.reduce((sum, line) => sum + line.qty, 0);
    rows.push({
      article,
      category: group[0].category,
      unit: group[0].unit,
      suppliers: quotes.length,
      qty,
      kg: qty,
      spend: group.reduce((sum, line) => sum + lineTotal(line), 0),
      avgPrice: weightedAverage(group),
      minPrice: cheapest.unitPrice,
      minSupplier: cheapest.supplier,
      minDate: cheapest.issuedOn,
      maxPrice: dearest.unitPrice,
      maxSupplier: dearest.supplier,
      maxDate: dearest.issuedOn,
      spreadPct:
        cheapest.unitPrice === 0 ? 0 : ((dearest.unitPrice - cheapest.unitPrice) / cheapest.unitPrice) * 100,
      changePct: periodChangePct(group),
      lastPrice: last.unitPrice,
      lastSupplier: last.supplier,
      lastDate: last.issuedOn,
    });
  }
  rows.sort((a, b) => b.spend - a.spend || a.article.localeCompare(b.article, 'es'));
  return rows;
}

export interface SupplierPrice {
  supplier: string;
  taxId: string;
  kg: number;
  spend: number;
  /** Cuts of this supplier, the ones they sold the most kilos of first. */
  cuts: string[];
}

export function supplierRows(lines: readonly PriceLine[]): SupplierPrice[] {
  const bySupplier = new Map<string, PriceLine[]>();
  for (const line of lines) {
    const group = bySupplier.get(line.supplier) ?? [];
    group.push(line);
    bySupplier.set(line.supplier, group);
  }
  const rows: SupplierPrice[] = [];
  for (const [supplier, group] of bySupplier) {
    const kgByArticle = new Map<string, number>();
    for (const line of group) kgByArticle.set(line.article, (kgByArticle.get(line.article) ?? 0) + line.qty);
    const cuts = [...kgByArticle.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es'))
      .map(([name]) => name);
    rows.push({
      supplier,
      taxId: group[0].supplierTaxId,
      kg: group.reduce((sum, line) => sum + (line.unit === 'kg' ? line.qty : 0), 0),
      spend: group.reduce((sum, line) => sum + lineTotal(line), 0),
      cuts,
    });
  }
  rows.sort((a, b) => b.kg - a.kg || a.supplier.localeCompare(b.supplier, 'es'));
  return rows;
}

/** Article where the latest prices of two suppliers are furthest apart. */
export function widestGap(rows: readonly ArticlePrice[]): ArticlePrice | undefined {
  return [...rows].filter((row) => row.suppliers >= 2).sort((a, b) => b.spreadPct - a.spreadPct)[0];
}

/** The invoice of this supplier and article just before `line`, from the whole base. */
export function previousLine(line: PriceLine, all: readonly PriceLine[] = PRICE_LINES): PriceLine | undefined {
  let best: PriceLine | undefined;
  for (const other of all) {
    if (other.article !== line.article || other.supplier !== line.supplier) continue;
    if (other.issuedOn >= line.issuedOn) continue;
    if (!best || other.issuedOn > best.issuedOn) best = other;
  }
  return best;
}

/** Percent change of a price against the previous one. `null` when there is nothing to compare. */
export function changePct(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

/** Articles that rose, the steepest first. */
export function topIncreases(rows: readonly ArticlePrice[], limit = 5): ArticlePrice[] {
  return [...rows]
    .filter((row) => row.changePct !== null && row.changePct > 0.05)
    .sort((a, b) => (b.changePct ?? 0) - (a.changePct ?? 0) || a.article.localeCompare(b.article, 'es'))
    .slice(0, limit);
}

/**
 * Pesos that would not have been spent if every line had used the cheapest supplier's
 * latest price in this set. A line already at or under that price adds nothing.
 */
export function potentialSavings(lines: readonly PriceLine[]): number {
  const cheapest = new Map(articleRows(lines).map((row) => [row.article, row.minPrice]));
  return lines.reduce((sum, line) => {
    const floor = cheapest.get(line.article) ?? line.unitPrice;
    return sum + Math.max(0, line.unitPrice - floor) * line.qty;
  }, 0);
}

export interface SupplierPosition {
  cheapest: number;
  mid: number;
  dearest: number;
}

/** How many of this supplier's articles are the cheapest, the dearest, or in between. */
export function supplierPosition(
  supplier: string,
  market: readonly ArticlePrice[],
  articles: readonly string[],
): SupplierPosition {
  const position: SupplierPosition = { cheapest: 0, mid: 0, dearest: 0 };
  for (const article of articles) {
    const row = market.find((item) => item.article === article);
    if (!row || row.suppliers < 2 || row.minSupplier === row.maxSupplier) {
      position.mid += 1;
      continue;
    }
    if (row.minSupplier === supplier) position.cheapest += 1;
    else if (row.maxSupplier === supplier) position.dearest += 1;
    else position.mid += 1;
  }
  return position;
}

export type SpendGrain = 'week' | 'month';

export function seriesGrain(days: number): SpendGrain {
  return days > 0 && days <= 60 ? 'week' : 'month';
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

function bucketStart(iso: string, grain: SpendGrain): string {
  if (grain === 'month') return `${iso.slice(0, 7)}-01`;
  const dt = new Date(`${iso}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() - ((dt.getUTCDay() + 6) % 7));
  return dt.toISOString().slice(0, 10);
}

function bucketLabel(key: string, grain: SpendGrain): string {
  if (grain === 'week') return `${key.slice(8, 10)}/${key.slice(5, 7)}`;
  const month = MONTHS[Number(key.slice(5, 7)) - 1] ?? key.slice(5, 7);
  return `${month} ${key.slice(0, 4)}`;
}

export interface SpendPoint {
  key: string;
  label: string;
  spend: number;
  changePct: number | null;
}

/**
 * Spend per week or month, and the average of each article's price change against the
 * previous bucket. The first bucket has no change.
 */
export function spendSeries(lines: readonly PriceLine[], grain: SpendGrain): SpendPoint[] {
  const groups = new Map<string, PriceLine[]>();
  for (const line of lines) {
    const key = bucketStart(line.issuedOn, grain);
    const group = groups.get(key) ?? [];
    group.push(line);
    groups.set(key, group);
  }
  let previous = new Map<string, number>();
  return [...groups.keys()].sort().map((key) => {
    const group = groups.get(key) ?? [];
    const byArticle = new Map<string, PriceLine[]>();
    for (const line of group) {
      const list = byArticle.get(line.article) ?? [];
      list.push(line);
      byArticle.set(line.article, list);
    }
    const averages = new Map<string, number>();
    for (const [article, list] of byArticle) averages.set(article, weightedAverage(list));
    const deltas: number[] = [];
    for (const [article, avg] of averages) {
      const before = previous.get(article);
      if (before === undefined) continue;
      const delta = changePct(avg, before);
      if (delta !== null) deltas.push(delta);
    }
    previous = averages;
    return {
      key,
      label: bucketLabel(key, grain),
      spend: group.reduce((sum, line) => sum + lineTotal(line), 0),
      changePct: deltas.length === 0 ? null : deltas.reduce((sum, delta) => sum + delta, 0) / deltas.length,
    };
  });
}

export function priceCoverage(lines: readonly PriceLine[]): {
  lines: number;
  invoices: number;
  suppliers: number;
  articles: number;
} {
  return {
    lines: lines.length,
    invoices: new Set(lines.map((line) => line.invoice)).size,
    suppliers: new Set(lines.map((line) => line.supplier)).size,
    articles: new Set(lines.map((line) => line.article)).size,
  };
}
