'use client';

import React, { useEffect, useId, useRef, useState } from 'react';

export type DailyPoint = {
  /** Day of the month, 1-based. */
  day: number;
  value: number;
  /** A day that has not happened: its value is a projection. */
  projected: boolean;
  /** Shown instead of the day number, for series that cross a month. */
  label?: string;
  /** A day that has not happened and has no projection: it keeps its place on the axis, empty. */
  future?: boolean;
};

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

const nfTick = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });

/** A readable axis step: the smallest of these that fits the tallest bar in at most five lines. */
const STEPS = [1, 2, 2.5, 5, 10, 20, 50, 100, 200, 500, 1000];
const niceTop = (max: number, whole: boolean) => {
  const step = STEPS.find((s) => max / s <= 5 && (!whole || Number.isInteger(s))) ?? 2000;
  return { step, top: Math.ceil(max / step) * step };
};

const TONES = {
  surface: {
    text: 'fill-text-muted',
    legend: 'text-text-muted',
    grid: 'stroke-border-subtle',
    base: 'stroke-border-strong',
    past: 'bg-primary fill-primary',
    projected: 'bg-primary-soft fill-primary-soft',
  },
  panel: {
    text: 'fill-panel-muted',
    legend: 'text-panel-muted',
    grid: 'stroke-panel-line',
    base: 'stroke-panel-bar-soft',
    past: 'bg-panel-bar fill-panel-bar',
    projected: 'bg-panel-bar-soft fill-panel-bar-soft',
  },
};
const TODAY = 'bg-panel-accent fill-panel-accent';

/**
 * One bar per day with a scale, as inline SVG: real days, today, projected days and an optional
 * pace line. A visually hidden table carries the same figures.
 */
export function DailyChart({
  days,
  title,
  caption,
  valueHeader,
  formatValue,
  formatDay,
  today,
  pace,
  unit = 1,
  unitLabel,
  tone = 'surface',
  mini = false,
  whole = false,
}: {
  days: DailyPoint[];
  /** Accessible summary of the chart. */
  title: string;
  /** Name and value column of the table. */
  caption: string;
  valueHeader: string;
  formatValue: (value: number) => string;
  formatDay: (day: number) => string;
  today?: number;
  pace?: { value: number; label: string };
  /** How many value units make one unit of the axis. */
  unit?: number;
  unitLabel?: string;
  /** `panel`: drawn on the navy panel. */
  tone?: keyof typeof TONES;
  /** Only the bars, for a summary: same title and table, no axis nor legend. */
  mini?: boolean;
  /** The values count things: the axis never shows half of one. */
  whole?: boolean;
}) {
  const titleId = useId();
  const [hostRef, hostWidth] = useWidth(640);
  const colors = TONES[tone];
  const W = Math.max(260, hostWidth);
  const compact = W < 480;
  const H = compact ? 180 : 232;
  const R = 4;
  const T = 24;
  const B = 28;
  const ph = H - T - B;
  const max = Math.max(Math.max(...days.map((d) => d.value), pace?.value ?? 0) / unit, 0.01) * 1.15;
  const { step, top } = niceTop(max, whole);
  const y = (v: number) => T + ph - (v / top) * ph;
  const ticks: number[] = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(v);
  // Room for the longest axis label (about 7px a character), never less than the usual margin.
  const longest = Math.max(...ticks.map((v) => nfTick.format(v).length), unitLabel?.length ?? 0);
  const L = Math.max(compact ? 32 : 44, longest * 7 + 10);
  const bw = (W - L - R) / days.length;
  const projected = days.some((d) => d.projected);
  const swatch = 'inline-block size-3 rounded-sm';
  const keyOf = (d: DailyPoint) => d.label ?? d.day;
  const table = (
    <table className="sr-only">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Día</th>
          <th scope="col">{valueHeader}</th>
          <th scope="col">Tipo</th>
        </tr>
      </thead>
      <tbody>
        {days.filter((d) => !d.future).map((d) => (
          <tr key={keyOf(d)}>
            <td>{keyOf(d)}</td>
            <td>{formatValue(d.value)}</td>
            <td>{d.projected ? 'Proyección' : 'Real'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  if (mini) {
    const tallest = Math.max(...days.map((d) => d.value)) || 1;
    return (
      <div ref={hostRef}>
        <svg role="img" aria-labelledby={titleId} viewBox={`0 0 ${W} 40`} width={W} height={40} className="block max-w-full">
          <title id={titleId}>{title}</title>
          {days.map((d, i) => {
            const w = W / days.length;
            const h = Math.max((d.value / tallest) * 40, 2);
            const last = i === days.length - 1;
            return (
              <rect
                key={keyOf(d)}
                x={i * w + w * 0.16}
                y={40 - h}
                width={w * 0.68}
                height={h}
                rx={2}
                className={last ? TODAY : colors.past}
              />
            );
          })}
        </svg>
        {table}
      </div>
    );
  }

  return (
    <div>
      <ul className={`mb-2 flex flex-wrap gap-x-4 gap-y-2 text-sm ${colors.legend}`}>
        <li className="flex items-center gap-2">
          <i aria-hidden="true" className={`${swatch} ${colors.past}`} />
          Días anteriores
        </li>
        {today !== undefined ? (
          <li className="flex items-center gap-2">
            <i aria-hidden="true" className={`${swatch} ${TODAY}`} />
            Hoy
          </li>
        ) : null}
        {projected ? (
          <li className="flex items-center gap-2">
            <i aria-hidden="true" className={`${swatch} ${colors.projected}`} />
            Proyección
          </li>
        ) : null}
        {pace ? (
          <li className="flex items-center gap-2">
            <i aria-hidden="true" className="inline-block w-4 border-t-2 border-dashed border-panel-accent" />
            {pace.label}
          </li>
        ) : null}
      </ul>
      <div ref={hostRef}>
        <svg role="img" aria-labelledby={titleId} viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block max-w-full">
          <title id={titleId}>{title}</title>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className={v === 0 ? colors.base : colors.grid} strokeWidth={1} />
              <text data-tick="" x={L - 8} y={y(v) + 4} textAnchor="end" className={`text-xs ${colors.text}`}>
                {nfTick.format(v)}
              </text>
            </g>
          ))}
          {days.map((d, i) => {
            const x = L + i * bw + bw * 0.16;
            const w = bw * 0.68;
            const h = Math.max((d.value / unit / top) * ph, 1);
            const fill = d.day === today ? TODAY : d.projected ? colors.projected : colors.past;
            return (
              <g key={keyOf(d)}>
                {d.future ? null : (
                  <rect x={x} y={T + ph - h} width={w} height={h} rx={4} className={fill}>
                    <title>
                      {formatDay(d.day)}: {formatValue(d.value)}
                      {d.projected ? ' (proyectado)' : ''}
                    </title>
                  </rect>
                )}
                {d.day === 1 || (d.day % 5 === 0 && days[i + 1]?.day !== 1) ? (
                  <text x={x + w / 2} y={H - 8} textAnchor="middle" className={`text-xs ${colors.text}`}>
                    {d.day}
                  </text>
                ) : null}
              </g>
            );
          })}
          {pace ? (
            <line
              data-pace=""
              x1={L}
              x2={W - R}
              y1={y(pace.value / unit)}
              y2={y(pace.value / unit)}
              className="stroke-panel-accent"
              strokeWidth={2}
              strokeDasharray="6 4"
            />
          ) : null}
          {unitLabel ? (
            <text x={L - 8} y={12} textAnchor="end" className={`text-xs ${colors.text}`}>
              {unitLabel}
            </text>
          ) : null}
        </svg>
      </div>
      {table}
    </div>
  );
}
