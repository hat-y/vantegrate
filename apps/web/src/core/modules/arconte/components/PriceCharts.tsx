'use client';

/**
 * Comparison and history for the selected cut, in the same SVG language as the
 * documents chart: a labeled peso scale, full supplier names, grid and legend.
 * The scale is bracketed around the quotes and printed, so a small gap stays
 * readable without pretending one price is twice the other.
 */

import { formatNumber } from '../lib/format';
import type { PriceLine } from '../lib/purchasePrices';

const SERIES = [
  { stroke: 'stroke-primary', dot: 'bg-primary' },
  { stroke: 'stroke-status-info', dot: 'bg-status-info' },
  { stroke: 'stroke-status-warning', dot: 'bg-status-warning' },
  { stroke: 'stroke-text-muted', dot: 'bg-text-muted' },
  { stroke: 'stroke-status-success', dot: 'bg-status-success' },
  { stroke: 'stroke-status-danger', dot: 'bg-status-danger' },
];

function niceStep(span: number): number {
  const raw = span / 4;
  const pow = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
  const n = raw / pow;
  const nice = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return nice * pow;
}

function niceBounds(prices: number[]): { floor: number; ceil: number; step: number } {
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const pad = min === max ? Math.max(min * 0.08, 1) : (max - min) * 0.45;
  const step = niceStep(max + pad - (min - pad));
  const floor = Math.floor((min - pad) / step) * step;
  const ceil = Math.max(floor + step, Math.ceil((max + pad) / step) * step);
  return { floor, ceil, step };
}

function ticksOf(bounds: { floor: number; ceil: number; step: number }): number[] {
  const ticks: number[] = [];
  for (let value = bounds.floor; value <= bounds.ceil + bounds.step / 10; value += bounds.step) {
    ticks.push(Math.round(value));
    if (ticks.length > 6) break;
  }
  return ticks;
}

function pesos(value: number): string {
  return formatNumber(value, 0, 0);
}

export function PriceColumns({
  article,
  quotes,
  cheapest,
  dearest,
}: {
  article: string;
  quotes: PriceLine[];
  cheapest: string | null;
  dearest: string | null;
}) {
  const ordered = [...quotes].sort((a, b) => a.unitPrice - b.unitPrice || a.supplier.localeCompare(b.supplier, 'es'));
  if (ordered.length === 0) return null;
  const bounds = niceBounds(ordered.map((quote) => quote.unitPrice));
  const span = Math.max(1, bounds.ceil - bounds.floor);
  const comparable = ordered.length > 1;
  const label = `Precios de ${article} por proveedor: ${ordered.map((quote) => `${quote.supplier} ${pesos(quote.unitPrice)}`).join(', ')}`;

  return (
    <figure className="min-w-0">
      <figcaption className="text-sm font-semibold">Último precio por proveedor</figcaption>
      <p className="mt-0.5 text-xs text-text-muted">
        Pesos por kilo. La escala va de {pesos(bounds.floor)} a {pesos(bounds.ceil)}.
      </p>
      <div role="img" aria-label={label} className="mt-4 flex flex-col gap-3">
        {ordered.map((quote) => {
          const tone =
            comparable && quote.supplier === dearest
              ? 'bg-status-danger'
              : comparable && quote.supplier === cheapest
                ? 'bg-status-success'
                : 'bg-primary';
          const width = Math.max(2, ((quote.unitPrice - bounds.floor) / span) * 100);
          return (
            <div key={quote.supplier}>
              <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate font-semibold" title={quote.supplier}>
                  {quote.supplier}
                </span>
                <span className="font-mono text-sm font-bold tabular-nums">{pesos(quote.unitPrice)}</span>
              </div>
              <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-surface-alt">
                <div className={`h-full rounded-full ${tone}`} style={{ width: `${width}%` }} />
              </div>
            </div>
          );
        })}
      </div>
      <div aria-hidden="true" className="mt-2 flex justify-between font-mono text-xs text-text-muted tabular-nums">
        <span>{pesos(bounds.floor)}</span>
        <span>{pesos(bounds.ceil)}</span>
      </div>
    </figure>
  );
}

export function PriceHistoryChart({ article, lines }: { article: string; lines: PriceLine[] }) {
  if (lines.length === 0) return null;
  const suppliers = [...new Set(lines.map((line) => line.supplier))].sort((a, b) => a.localeCompare(b, 'es'));
  const dated = [...lines].sort((a, b) => a.issuedOn.localeCompare(b.issuedOn) || a.supplier.localeCompare(b.supplier, 'es'));
  const dates = [...new Set(dated.map((line) => line.issuedOn))];
  const bounds = niceBounds(lines.map((line) => line.unitPrice));
  const ticks = ticksOf(bounds);
  const span = Math.max(1, bounds.ceil - bounds.floor);
  const minDate = Date.parse(`${dates[0]}T00:00:00Z`);
  const maxDate = Date.parse(`${dates[dates.length - 1]}T00:00:00Z`);
  const spanDate = Math.max(1, maxDate - minDate);

  const W = 700;
  const H = 240;
  const padL = 64;
  const padR = 16;
  const padT = 16;
  const padB = 32;

  const xOf = (iso: string) => {
    if (minDate === maxDate) return (padL + (W - padR)) / 2;
    const t = Date.parse(`${iso}T00:00:00Z`);
    return padL + ((t - minDate) / spanDate) * (W - padL - padR);
  };
  const yOf = (price: number) => padT + (1 - (price - bounds.floor) / span) * (H - padT - padB);
  const dayLabel = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  const labeledDates = dates.reduce<string[]>((kept, iso) => {
    const last = kept[kept.length - 1];
    if (!last || xOf(iso) - xOf(last) >= 72) return [...kept, iso];
    if (iso === dates[dates.length - 1]) return [...kept.slice(0, -1), iso];
    return kept;
  }, []);
  const label = `Evolución de ${article}: ${lines.length} compras, de ${pesos(Math.min(...lines.map((line) => line.unitPrice)))} a ${pesos(Math.max(...lines.map((line) => line.unitPrice)))}`;

  return (
    <figure className="min-w-0">
      <figcaption className="text-sm font-semibold">Evolución del precio</figcaption>
      <p className="mt-0.5 text-xs text-text-muted">Pesos por kilo en cada factura del período.</p>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} className="mt-2 h-56 w-full">
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={padL} x2={W - padR} y1={yOf(tick)} y2={yOf(tick)} className="stroke-border-subtle" strokeDasharray="4 4" />
            <text x={padL - 8} y={yOf(tick) + 4} textAnchor="end" className="fill-text-muted text-xs font-semibold">
              {pesos(tick)}
            </text>
          </g>
        ))}
        {suppliers.map((name, index) => {
          const points = dated.filter((line) => line.supplier === name);
          const d = points.map((point, i) => `${i === 0 ? 'M' : 'L'} ${xOf(point.issuedOn)},${yOf(point.unitPrice)}`).join(' ');
          const series = SERIES[index % SERIES.length];
          return (
            <g key={name}>
              {points.length > 1 ? (
                <path
                  d={d}
                  fill="none"
                  className={series.stroke}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={index >= SERIES.length ? '5 4' : undefined}
                />
              ) : null}
              {points.map((point) => (
                <circle
                  key={`${point.invoice}-${point.issuedOn}`}
                  cx={xOf(point.issuedOn)}
                  cy={yOf(point.unitPrice)}
                  r={4}
                  className={`${series.stroke} fill-surface`}
                  strokeWidth={2}
                >
                  <title>{`${name}: ${pesos(point.unitPrice)}`}</title>
                </circle>
              ))}
            </g>
          );
        })}
        {labeledDates.map((iso) => (
          <text key={iso} x={xOf(iso)} y={H - 8} textAnchor="middle" className="fill-text-muted text-xs font-semibold">
            {dayLabel(iso)}
          </text>
        ))}
      </svg>
      <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
        {suppliers.map((name, index) => (
          <li key={name} className="flex min-w-0 items-center gap-2 text-xs font-semibold text-text-muted">
            <span aria-hidden="true" className={`size-2.5 flex-none rounded-full ${SERIES[index % SERIES.length].dot}`} />
            <span className="truncate">{name}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}
