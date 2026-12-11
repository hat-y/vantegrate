'use client';

/**
 * "Precios de compra" on Estadísticas: the CLISA base. Figures come from `purchasePrices`
 * (a fixture of processed invoices), not from the insights API and not from an AI question.
 * The Excel file is the whole history.
 */

import { useState } from 'react';
import { Banknote, Download, FileText, Receipt, Users, type LucideIcon } from 'lucide-react';
import { PERIODS } from '../lib/contract';
import { formatMoney, formatNumber, isoToDmy } from '../lib/format';
import { downloadPurchaseWorkbook, WORKBOOK_FILENAME } from '../lib/purchaseWorkbook';
import {
  PRICE_CATEGORIES,
  PRICE_CURRENCY,
  articleRows,
  changePct,
  latestQuotes,
  linesInWindow,
  potentialSavings,
  previousLine,
  seriesGrain,
  spendSeries,
  supplierPosition,
  supplierRows,
  topIncreases,
  widestGap,
  type ArticlePrice,
  type PriceCategory,
  type PriceLine,
  type SpendGrain,
} from '../lib/purchasePrices';
import { PriceColumns, PriceHistoryChart, SpendCombo, SupplierMix, TopRisers } from './PriceCharts';
import { Btn, Card, FOCUS } from './ui';

const PERIOD_PHRASE: Record<number, string> = {
  0: 'todo el historial',
  30: 'los últimos 30 días',
  60: 'los últimos 60 días',
  90: 'los últimos 90 días',
  365: 'el último año',
};

type SortKey = 'article' | 'qty' | 'avg' | 'spread' | 'change';

const TH = 'px-3 py-3 text-left text-xs font-semibold uppercase leading-4 tracking-wider whitespace-nowrap';
const TD = 'px-3 py-3 align-middle border-t border-border-subtle whitespace-nowrap';

function money(value: number): string {
  return formatMoney(value, PRICE_CURRENCY);
}

function moneyWhole(value: number): string {
  return money(Math.round(value)).replace(/,\d\d$/, '');
}

function qtyText(qty: number, unit: string): string {
  return `${formatNumber(qty, 0, 0)} ${unit}`;
}

function grainFor(days: number, from: string, to: string, lines: PriceLine[]): SpendGrain {
  if (!from && !to) return seriesGrain(days);
  const dates = lines.map((line) => line.issuedOn).sort();
  if (dates.length < 2) return 'month';
  const span = Date.parse(`${dates[dates.length - 1]}T00:00:00Z`) - Date.parse(`${dates[0]}T00:00:00Z`);
  return span <= 60 * 86_400_000 ? 'week' : 'month';
}

function compareRows(a: ArticlePrice, b: ArticlePrice, sort: { key: SortKey; dir: 'asc' | 'desc' }): number {
  const dir = sort.dir === 'asc' ? 1 : -1;
  if (sort.key === 'article') return a.article.localeCompare(b.article, 'es') * dir;
  const value = (row: ArticlePrice): number => {
    if (sort.key === 'qty') return row.qty;
    if (sort.key === 'avg') return row.avgPrice;
    if (sort.key === 'change') return row.changePct ?? Number.NEGATIVE_INFINITY;
    return row.suppliers >= 2 ? row.spreadPct : Number.NEGATIVE_INFINITY;
  };
  return (value(a) - value(b)) * dir || a.article.localeCompare(b.article, 'es');
}

function deltaText(pct: number): string {
  const text = formatNumber(Math.abs(pct), 1, 1);
  if (pct > 0.05) return `+${text}%`;
  if (pct < -0.05) return `-${text}%`;
  return '0,0%';
}

function Kpi({ label, value, hint, icon: Icon }: { label: string; value: string; hint: string; icon: LucideIcon }) {
  return (
    <article aria-label={label} className="relative min-w-0 overflow-hidden rounded-xl border border-border-subtle bg-surface p-5 shadow-card">
      <span aria-hidden="true" className="pointer-events-none absolute -bottom-6 -right-6 size-24 rounded-full bg-primary-soft opacity-45" />
      <div className="relative flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-text-muted">{label}</p>
          <p className="mt-1 whitespace-nowrap font-display text-2xl font-bold leading-8">{value}</p>
        </div>
        <span aria-hidden="true" className="grid size-10 flex-none place-items-center rounded-full bg-primary-soft text-primary">
          <Icon className="size-5" />
        </span>
      </div>
      <p className="relative mt-2 text-xs leading-4 text-text-muted">{hint}</p>
    </article>
  );
}

export default function PurchasePricesPanel({ days, from = '', to = '' }: { days: number; from?: string; to?: string }) {
  const [category, setCategory] = useState<'Todos' | PriceCategory>('Todos');
  const [supplier, setSupplier] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState('Asado');
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'spread', dir: 'desc' });

  const period = days <= 0 ? 'Todo el historial' : (PERIODS.find((item) => item.days === days)?.label ?? `Últimos ${days} días`);
  const phrase =
    from || to
      ? `el rango ${from ? isoToDmy(from) : 'el inicio'} a ${to ? isoToDmy(to) : 'hoy'}`
      : (PERIOD_PHRASE[days] ?? period.toLowerCase());
  const windowLines = linesInWindow(days, undefined, { from, to });
  const categoryLines = category === 'Todos' ? windowLines : windowLines.filter((line) => line.category === category);
  const market = articleRows(categoryLines);
  const marketByArticle = new Map(market.map((row) => [row.article, row]));
  const suppliers = supplierRows(categoryLines);
  const activeSupplier = suppliers.some((row) => row.supplier === supplier) ? supplier : null;
  const kpiLines = activeSupplier ? categoryLines.filter((line) => line.supplier === activeSupplier) : categoryLines;
  const needle = query.trim().toLowerCase();
  const supplierArticles = activeSupplier ? new Set(suppliers.find((row) => row.supplier === activeSupplier)?.cuts ?? []) : null;
  const rows = [...market]
    .filter((row) => !needle || row.article.toLowerCase().includes(needle))
    .filter((row) => !supplierArticles || supplierArticles.has(row.article))
    .sort((a, b) => compareRows(a, b, sort));
  const selectedName = rows.some((row) => row.article === picked) ? picked : (rows[0]?.article ?? null);
  const selectedMarket = selectedName ? marketByArticle.get(selectedName) : undefined;
  const selectedLines = selectedName ? categoryLines.filter((line) => line.article === selectedName) : [];
  const quotes = latestQuotes(selectedLines);
  const history = [...selectedLines].sort(
    (a, b) => b.issuedOn.localeCompare(a.issuedOn) || a.supplier.localeCompare(b.supplier, 'es'),
  );
  const gap = widestGap(market);
  const savings = potentialSavings(categoryLines);
  const active = suppliers.find((row) => row.supplier === activeSupplier);
  const position = active ? supplierPosition(active.supplier, market, active.cuts) : null;
  const invoices = new Set(kpiLines.map((line) => line.invoice)).size;
  const spend = kpiLines.reduce((sum, line) => sum + line.qty * line.unitPrice, 0);
  const rankedSuppliers = [...suppliers].sort((a, b) => b.spend - a.spend || a.supplier.localeCompare(b.supplier, 'es'));
  const maxSpend = Math.max(1, ...rankedSuppliers.map((row) => row.spend));
  const risers = topIncreases(market);
  const series = spendSeries(categoryLines, grainFor(days, from, to, categoryLines));

  function toggleSort(key: SortKey) {
    setSort((current) =>
      current.key === key ? { key, dir: current.dir === 'desc' ? 'asc' : 'desc' } : { key, dir: key === 'article' ? 'asc' : 'desc' },
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col items-end gap-1">
        <Btn
          variant="primary"
          onClick={() => downloadPurchaseWorkbook()}
          title={`${WORKBOOK_FILENAME}. Incluye historial completo · Sin consumo de hojas`}
        >
          <Download className="size-4" aria-hidden="true" />
          Exportar Excel
        </Btn>
        <p className="text-xs text-text-muted">Incluye historial completo · Sin consumo de hojas</p>
      </div>

      <section aria-label="Indicadores de precios" className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Kpi
          label="Artículos con precio"
          value={formatNumber(new Set(kpiLines.map((line) => line.article)).size, 0, 0)}
          hint={activeSupplier ? `Que le compran a ${activeSupplier}` : 'Con al menos una factura en el período'}
          icon={FileText}
        />
        <Kpi
          label="Proveedores"
          value={formatNumber(new Set(kpiLines.map((line) => line.supplier)).size, 0, 0)}
          hint="Activos en el período"
          icon={Users}
        />
        <Kpi
          label="Facturas procesadas"
          value={formatNumber(invoices, 0, 0)}
          hint="Total analizado en el período"
          icon={Receipt}
        />
        <Kpi
          label="Gasto del período"
          value={moneyWhole(spend)}
          hint={`${period}, al precio unitario de cada factura`}
          icon={Banknote}
        />
      </section>

      <Card aria-labelledby="arconte-h-prices">
          <header className="flex flex-wrap items-end justify-between gap-3 border-b border-border-subtle p-5">
            <div>
              <h2 id="arconte-h-prices" className="font-display text-lg font-semibold tracking-tight">
                Artículos y cortes
              </h2>
              <p className="mt-0.5 text-xs text-text-muted">
                El más caro y el más barato son el último precio de cada proveedor en {phrase}.
              </p>
            </div>
            <label className="block min-w-48 flex-1 text-xs text-text-muted sm:max-w-xs">
              Buscar artículo
              <input
                type="search"
                value={query}
                onChange={(ev) => setQuery(ev.target.value)}
                placeholder="Asado, bolsas, detergente…"
                aria-label="Buscar artículo"
                className={`mt-1 h-9 w-full rounded-lg border border-border-subtle bg-surface px-3 text-sm text-text-main ${FOCUS}`}
              />
            </label>
          </header>
          <div className="flex flex-wrap gap-2 px-5 pt-4" role="group" aria-label="Rubro">
            {(['Todos', ...PRICE_CATEGORIES] as const).map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={category === item}
                onClick={() => setCategory(item)}
                className={[
                  'min-h-9 rounded-full border px-3 text-xs font-semibold',
                  FOCUS,
                  category === item
                    ? 'border-primary bg-primary-soft text-primary'
                    : 'border-border-subtle bg-surface text-text-muted hover:text-text-main',
                ].join(' ')}
              >
                {item}
              </button>
            ))}
          </div>
          {rows.length === 0 ? (
            <p className="px-5 py-10 text-sm text-text-muted">Ningún artículo coincide con este filtro.</p>
          ) : (
            <div className="overflow-x-auto">
              <table aria-label="Precios de compra por artículo" className="w-full border-collapse text-sm">
                <thead>
                  <tr className="text-text-muted">
                    <SortHeader label="Artículo" sortKey="article" sort={sort} onSort={toggleSort} />
                    <th scope="col" className={TH}>Rubro</th>
                    <SortHeader label="Cantidad" sortKey="qty" sort={sort} onSort={toggleSort} align="right" />
                    <th scope="col" className={`${TH} text-right`}>Más barato</th>
                    <th scope="col" className={`${TH} text-right`}>Más caro</th>
                    <SortHeader label="Promedio" sortKey="avg" sort={sort} onSort={toggleSort} align="right" />
                    <SortHeader label="Brecha %" sortKey="spread" sort={sort} onSort={toggleSort} align="right" />
                    <SortHeader label="Var. período" sortKey="change" sort={sort} onSort={toggleSort} align="right" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const quote = marketByArticle.get(row.article) ?? row;
                    const on = quote.article === selectedName;
                    return (
                      <PriceRow
                        key={row.article}
                        row={row}
                        market={quote}
                        selected={on}
                        onSelect={() => setPicked(row.article)}
                      />
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
      </Card>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3">
          <Card aria-labelledby="arconte-h-gap">
            <header className="border-b border-border-subtle p-5">
              <h2 id="arconte-h-gap" className="font-display text-lg font-semibold tracking-tight">
                Mayor brecha
              </h2>
              <p className="mt-0.5 text-xs text-text-muted">Dónde más se abre el precio entre proveedores</p>
            </header>
            {gap ? (
              <p data-testid="price-gap" className="p-5 text-sm leading-6">
                En {phrase}, la mayor brecha es <strong className="font-semibold">{gap.article}</strong>:{' '}
                {gap.maxSupplier} lo factura a {money(gap.maxPrice)} ({isoToDmy(gap.maxDate)}),{' '}
                {formatNumber(gap.spreadPct, 1, 1)}% por encima de {gap.minSupplier} ({money(gap.minPrice)},{' '}
                {isoToDmy(gap.minDate)}).
              </p>
            ) : (
              <p className="p-5 text-sm text-text-muted">No hay dos proveedores para comparar en este período.</p>
            )}
          </Card>

          <Card aria-labelledby="arconte-h-savings">
            <header className="border-b border-border-subtle p-5">
              <h2 id="arconte-h-savings" className="font-display text-lg font-semibold tracking-tight">
                Ahorro potencial
              </h2>
              <p className="mt-0.5 text-xs text-text-muted">Si cada compra se hubiera hecho al precio más bajo del período</p>
            </header>
            <p data-testid="price-savings" className="p-5 text-sm leading-6">
              <strong className="font-semibold">{moneyWhole(savings)}</strong> de ahorro potencial en {phrase}.
            </p>
          </Card>

          <Card aria-labelledby="arconte-h-who">
            <header className="border-b border-border-subtle p-5">
              <h2 id="arconte-h-who" className="font-display text-lg font-semibold tracking-tight">
                A quién le compran
              </h2>
              <p className="mt-0.5 text-xs text-text-muted">Gasto en {phrase}. Tocá uno para ver sus artículos.</p>
            </header>
            {active ? (
              <div className="border-b border-border-subtle px-5 py-4">
                <p data-testid="supplier-cuts" className="text-sm leading-6">
                  A {active.supplier} le compraron {active.cuts.length} {active.cuts.length === 1 ? 'artículo' : 'artículos'}.
                  Los de más cantidad: {active.cuts.slice(0, 3).join(', ')}.
                </p>
                {position ? (
                  <div className="mt-4">
                    <SupplierMix
                      supplier={active.supplier}
                      cheapest={position.cheapest}
                      mid={position.mid}
                      dearest={position.dearest}
                    />
                  </div>
                ) : null}
              </div>
            ) : null}
            <ul aria-label="Proveedores por gasto" className="m-0 flex list-none flex-col gap-2 p-5">
              {rankedSuppliers.map((row) => {
                const on = row.supplier === activeSupplier;
                return (
                  <li key={row.supplier}>
                    <button
                      type="button"
                      aria-pressed={on}
                      aria-label={row.supplier}
                      onClick={() => setSupplier(on ? null : row.supplier)}
                      className={[
                        'w-full rounded-lg px-2 py-1.5 text-left',
                        FOCUS,
                        on ? 'bg-primary-soft' : 'hover:bg-surface-alt',
                      ].join(' ')}
                    >
                      <span className="mb-1.5 flex justify-between gap-2 text-xs leading-4">
                        <b className="min-w-0 truncate font-semibold">{row.supplier}</b>
                        <span className="whitespace-nowrap text-text-muted">{moneyWhole(row.spend)}</span>
                      </span>
                      <span aria-hidden="true" className="block h-2.5 overflow-hidden rounded-full bg-surface-alt">
                        <span
                          className="block h-full rounded-full bg-primary"
                          style={{ width: `${Math.max(8, (row.spend / maxSpend) * 100)}%` }}
                        />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </Card>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card aria-labelledby="arconte-h-risers">
          <header className="border-b border-border-subtle p-5">
            <h2 id="arconte-h-risers" className="font-display text-lg font-semibold tracking-tight">
              Mayor aumento
            </h2>
            <p className="mt-0.5 text-xs text-text-muted">Artículos que más subieron en {phrase}</p>
          </header>
          <div className="p-5">
            <TopRisers rows={risers.flatMap((row) => (row.changePct === null ? [] : [{ article: row.article, changePct: row.changePct }]))} />
          </div>
        </Card>
        <Card aria-labelledby="arconte-h-evolve" className="lg:col-span-2">
          <details open>
            <summary id="arconte-h-evolve" className={`cursor-pointer list-none border-b border-border-subtle p-5 ${FOCUS}`}>
              <span className="font-display text-lg font-semibold tracking-tight">Evolución del gasto</span>
              <span className="mt-0.5 block text-xs font-normal text-text-muted">
                Cuánto se gastó y cuánto se movieron los precios, en {phrase}
              </span>
            </summary>
            <div className="p-5">
              <SpendCombo points={series} />
            </div>
          </details>
        </Card>
      </div>

      {selectedName && selectedMarket ? (
        <Card aria-labelledby="arconte-h-article">
          <header className="border-b border-border-subtle p-5">
            <h2 id="arconte-h-article" className="font-display text-lg font-semibold tracking-tight">
              {selectedName}
            </h2>
            <p className="mt-0.5 text-xs text-text-muted">
              {selectedMarket.category} · último precio de cada proveedor en {phrase}. La variación es contra la
              factura anterior de ese proveedor, aunque haya quedado fuera del período.
            </p>
          </header>
          <div className="space-y-8 border-b border-border-subtle p-5">
            <PriceColumns
              article={selectedName}
              quotes={quotes}
              cheapest={selectedMarket.suppliers >= 2 ? selectedMarket.minSupplier : null}
              dearest={selectedMarket.suppliers >= 2 ? selectedMarket.maxSupplier : null}
            />
            <PriceHistoryChart article={selectedName} lines={selectedLines} />
          </div>
          <ul aria-label={`Precios de ${selectedName}`} className="m-0 flex list-none flex-col gap-4 p-5">
            {quotes.map((quote) => {
              const previous = previousLine(quote);
              const delta = previous ? changePct(quote.unitPrice, previous.unitPrice) : null;
              const dearest = quote.supplier === selectedMarket.maxSupplier && selectedMarket.suppliers >= 2;
              const cheapest = quote.supplier === selectedMarket.minSupplier && selectedMarket.suppliers >= 2;
              return (
                <li key={quote.supplier}>
                  <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2 text-sm">
                    <span className="font-semibold">
                      {quote.supplier}
                      {dearest ? (
                        <span className="ml-2 rounded-full bg-status-danger-soft px-2 py-0.5 text-[10px] font-bold text-status-danger">
                          Más caro
                        </span>
                      ) : null}
                      {cheapest ? (
                        <span className="ml-2 rounded-full bg-status-success-soft px-2 py-0.5 text-[10px] font-bold text-status-success">
                          Más barato
                        </span>
                      ) : null}
                    </span>
                    <span className="font-mono text-sm font-bold">{money(quote.unitPrice)}</span>
                  </div>
                  <p className="text-xs text-text-muted">
                    {isoToDmy(quote.issuedOn)} · {quote.invoice} · {qtyText(quote.qty, quote.unit)}
                    {delta !== null ? (
                      <>
                        {' '}
                        ·{' '}
                        <span className={delta > 0.05 ? 'font-semibold text-status-danger' : 'font-semibold text-status-success'}>
                          {deltaText(delta)} vs. la factura anterior
                        </span>
                      </>
                    ) : null}
                  </p>
                </li>
              );
            })}
          </ul>
          <div className="overflow-x-auto border-t border-border-subtle">
            <table aria-label={`Historial de ${selectedName}`} className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-text-muted">
                  <th scope="col" className={TH}>Fecha</th>
                  <th scope="col" className={TH}>Proveedor</th>
                  <th scope="col" className={TH}>Comprobante</th>
                  <th scope="col" className={`${TH} text-right`}>Cantidad</th>
                  <th scope="col" className={`${TH} text-right`}>Precio</th>
                  <th scope="col" className={`${TH} text-right`}>Vs. anterior</th>
                </tr>
              </thead>
              <tbody>
                {history.map((line) => (
                  <HistoryRow key={`${line.invoice}-${line.article}-${line.supplier}`} line={line} />
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
    </div>
  );
}

function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
  align = 'left',
}: {
  label: string;
  sortKey: SortKey;
  sort: { key: SortKey; dir: 'asc' | 'desc' };
  onSort: (key: SortKey) => void;
  align?: 'left' | 'right';
}) {
  const on = sort.key === sortKey;
  return (
    <th scope="col" aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={`${TH} ${align === 'right' ? 'text-right' : ''}`}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`inline-flex items-center gap-1 rounded-sm ${align === 'right' ? 'flex-row-reverse' : ''} ${FOCUS}`}
      >
        {label}
        <span aria-hidden="true" className="text-[10px] leading-none">
          {on ? (sort.dir === 'asc' ? '↑' : '↓') : ''}
        </span>
      </button>
    </th>
  );
}

function PriceRow({
  row,
  market,
  selected,
  onSelect,
}: {
  row: ArticlePrice;
  market: ArticlePrice;
  selected: boolean;
  onSelect: () => void;
}) {
  const comparable = market.suppliers >= 2;
  return (
    <tr
      data-testid={`price-article-${row.article}`}
      aria-selected={selected}
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          onSelect();
        }
      }}
      className={[
        'cursor-pointer outline-none hover:bg-surface-alt/60 focus-visible:bg-primary-soft/40',
        selected ? 'bg-primary-soft/50' : '',
      ].join(' ')}
    >
      <th scope="row" className={`${TD} text-left font-semibold`}>
        {row.article}
      </th>
      <td className={`${TD} text-text-muted`}>{row.category}</td>
      <td className={`${TD} text-right font-mono`}>{qtyText(row.qty, row.unit)}</td>
      <td className={`${TD} text-right`}>
        <span className="block font-mono font-bold text-status-success">{money(market.minPrice)}</span>
        <span className="block max-w-56 truncate text-xs text-text-muted" title={market.minSupplier}>
          {market.minSupplier}
        </span>
      </td>
      <td className={`${TD} text-right`}>
        <span className={`block font-mono font-bold ${comparable ? 'text-status-danger' : ''}`}>{money(market.maxPrice)}</span>
        <span className="block max-w-56 truncate text-xs text-text-muted" title={market.maxSupplier}>
          {market.maxSupplier}
        </span>
      </td>
      <td className={`${TD} text-right font-mono`}>{money(market.avgPrice)}</td>
      <td className={`${TD} text-right`}>
        {comparable ? (
          <span className="font-mono">{formatNumber(market.spreadPct, 1, 1)}%</span>
        ) : (
          <span className="inline-flex rounded-full bg-surface-alt px-2 py-0.5 text-[10px] font-bold leading-4 text-text-muted">
            Único prov.
          </span>
        )}
      </td>
      <td
        className={[
          TD,
          'text-right font-mono',
          market.changePct === null
            ? 'text-text-muted'
            : market.changePct > 0.05
              ? 'text-status-danger'
              : 'text-status-success',
        ].join(' ')}
      >
        {market.changePct === null ? '—' : deltaText(market.changePct)}
      </td>
    </tr>
  );
}

function HistoryRow({ line }: { line: PriceLine }) {
  const previous = previousLine(line);
  const delta = previous ? changePct(line.unitPrice, previous.unitPrice) : null;
  return (
    <tr>
      <td className={TD}>{isoToDmy(line.issuedOn)}</td>
      <td className={TD}>{line.supplier}</td>
      <td className={`${TD} font-mono text-xs`}>{line.invoice}</td>
      <td className={`${TD} text-right font-mono`}>{qtyText(line.qty, line.unit)}</td>
      <td className={`${TD} text-right font-mono`}>{money(line.unitPrice)}</td>
      <td
        className={[
          TD,
          'text-right font-mono',
          delta === null ? 'text-text-muted' : delta > 0.05 ? 'text-status-danger' : 'text-status-success',
        ].join(' ')}
      >
        {delta === null ? '—' : deltaText(delta)}
      </td>
    </tr>
  );
}
