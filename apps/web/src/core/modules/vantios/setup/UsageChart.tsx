'use client';

import React, { useEffect, useRef, useState } from 'react';
import { formatUsd } from './money';
import { microToCents, type DayPoint } from './usageMath';

const nf0 = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });
const MICRO_PER_USD = 1_000_000;

/** Width of an element, followed as it resizes. jsdom has no ResizeObserver: the fallback is used there. */
function useWidth(fallback: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** A readable axis step: the smallest of these that fits the tallest bar in at most five lines. */
const STEPS = [1, 2, 2.5, 5, 10, 20, 50, 100, 200, 500, 1000];
const niceTop = (max: number) => {
  const step = STEPS.find((s) => max / s <= 5) ?? 2000;
  return { step, top: Math.ceil(max / step) * step };
};

/**
 * Daily spend of the month as accessible inline SVG: a bar per day (real, then projected), the
 * budget pace line and "today". Axis figures are whole dollars for placement only; every amount
 * a person reads comes from integer micro-USD. A visually hidden table carries the same data.
 */
export function UsageChart({
  days,
  paceMicro,
  todayDay,
  monthName,
  spentMicro,
  projectedMicro,
}: {
  days: DayPoint[];
  /** Budget divided by the days of the month: the line bars are read against. */
  paceMicro: number;
  todayDay: number;
  monthName: string;
  spentMicro: number;
  projectedMicro: number;
}) {
  const [hostRef, hostWidth] = useWidth(640);
  const W = Math.max(260, hostWidth);
  const compact = W < 480;
  const H = compact ? 200 : 244;
  const L = compact ? 32 : 44;
  const R = 4;
  const T = compact ? 24 : 26;
  const B = compact ? 26 : 28;
  const pw = W - L - R;
  const ph = H - T - B;
  const bw = pw / days.length;
  const maxUsd = Math.max(Math.max(...days.map((d) => d.micro), paceMicro) / MICRO_PER_USD, 0.01) * 1.15;
  const { step, top } = niceTop(maxUsd);
  const y = (usd: number) => T + ph - (usd / top) * ph;
  const ticks: number[] = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(v);
  const title = `Gasto diario de ${monthName}: ${formatUsd(microToCents(spentMicro))} hasta el día ${todayDay} y ${formatUsd(
    microToCents(projectedMicro),
  )} proyectados a fin de mes, con un ritmo de presupuesto de ${formatUsd(microToCents(paceMicro))} por día.`;
  const tx = L + todayDay * bw;

  return (
    <div>
      <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-text-muted">
        <li className="flex items-center gap-1.5">
          <i aria-hidden="true" className="inline-block h-3 w-3 rounded-sm bg-primary" />
          Gasto real
        </li>
        <li className="flex items-center gap-1.5">
          <i aria-hidden="true" className="inline-block h-3 w-3 rounded-sm border border-dashed border-primary bg-primary-soft" />
          Proyección
        </li>
        <li className="flex items-center gap-1.5">
          <i aria-hidden="true" className="inline-block w-4 border-t-2 border-dashed border-status-warning" />
          Ritmo del presupuesto: {formatUsd(microToCents(paceMicro))} por día
        </li>
      </ul>
      <div ref={hostRef}>
        <svg
          role="img"
          aria-labelledby="usage-chart-title"
          viewBox={`0 0 ${W} ${H}`}
          width={W}
          height={H}
          className="block max-w-full"
        >
          <title id="usage-chart-title">{title}</title>
          {ticks.map((v) => (
            <g key={v}>
              <line
                x1={L}
                x2={W - R}
                y1={y(v)}
                y2={y(v)}
                className={v === 0 ? 'stroke-border-strong' : 'stroke-border-subtle'}
                strokeWidth={1}
              />
              <text x={L - 6} y={y(v) + 4} textAnchor="end" className="fill-text-muted text-xs">
                {nf0.format(v)}
              </text>
            </g>
          ))}
          {days.map((d, i) => {
            const x = L + i * bw + bw * 0.16;
            const w = bw * 0.68;
            const h = Math.max((d.micro / MICRO_PER_USD / top) * ph, 1);
            return (
              <g key={d.day}>
                <rect
                  x={x}
                  y={T + ph - h}
                  width={w}
                  height={h}
                  rx={2}
                  className={d.projected ? 'fill-primary-soft stroke-primary' : 'fill-primary'}
                  strokeWidth={d.projected ? 1 : 0}
                  strokeDasharray={d.projected ? '3 2' : undefined}
                >
                  <title>
                    {d.day} de {monthName}: {formatUsd(microToCents(d.micro))}
                    {d.projected ? ' (proyectado)' : ''}
                  </title>
                </rect>
                {d.day === 1 || d.day % 5 === 0 ? (
                  <text x={x + w / 2} y={H - 8} textAnchor="middle" className="fill-text-muted text-xs">
                    {d.day}
                  </text>
                ) : null}
              </g>
            );
          })}
          <line x1={tx} x2={tx} y1={T - 6} y2={T + ph} className="stroke-text-main" strokeWidth={1} />
          <text x={tx - 6} y={T - 8} textAnchor="end" className="fill-text-main text-xs font-semibold">
            Hoy, {todayDay} {monthName.slice(0, 3)}
          </text>
          <line
            x1={L}
            x2={W - R}
            y1={y(paceMicro / MICRO_PER_USD)}
            y2={y(paceMicro / MICRO_PER_USD)}
            className="stroke-status-warning"
            strokeWidth={2}
            strokeDasharray="6 4"
          />
          <text x={L - 6} y={T - 14} textAnchor="end" className="fill-text-muted text-xs">
            US$
          </text>
        </svg>
      </div>
      <table className="sr-only">
        <caption>Gasto por día, {monthName}</caption>
        <thead>
          <tr>
            <th scope="col">Día</th>
            <th scope="col">Gasto</th>
            <th scope="col">Tipo</th>
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.day}>
              <td>{d.day}</td>
              <td>{formatUsd(microToCents(d.micro))}</td>
              <td>{d.projected ? 'Proyección' : 'Real'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
