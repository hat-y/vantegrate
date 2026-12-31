'use client';

/**
 * Charts of Estadísticas, as small SVG components (the app has no chart library): an area chart
 * with a keyboard-reachable cursor and the straight bars of the statuses. Colors are
 * the design-system tokens, through Tailwind classes (`stroke-primary`, `bg-status-info`...), never
 * a literal color.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BarList } from '@/core/components/ui/BarList';
import type { ArconteInsightsSlice } from '../lib/contract';
import { SOURCE_LONG_LABEL, STATUS_LABEL, type DocumentSource, type DocumentStatus } from '../lib/contract';
import { formatNumber, isoToDmy } from '../lib/format';

const W = 700;
const H = 260;
const PX = 40;
const PT = 20;
const PB = 40;

interface Point {
  x: number;
  y: number;
  slice: ArconteInsightsSlice;
}

function pointsOf(series: ArconteInsightsSlice[], w: number): Point[] {
  const max = Math.max(1, ...series.map((s) => s.total)) * 1.15;
  const width = w - PX * 2;
  const height = H - PT - PB;
  return series.map((slice, i) => ({
    x: series.length === 1 ? w / 2 : PX + (i / (series.length - 1)) * width,
    y: H - PB - (slice.total / max) * height,
    slice,
  }));
}

function curve(p: Point[]): string {
  let d = `M ${p[0].x},${p[0].y}`;
  for (let i = 0; i < p.length - 1; i++) {
    const cx = (p[i].x + p[i + 1].x) / 2;
    d += ` C ${cx},${p[i].y} ${cx},${p[i + 1].y} ${p[i + 1].x},${p[i + 1].y}`;
  }
  return d;
}

/**
 * Documents received per day or week. The headline is the total of the period until a day is gone
 * over, with the pointer or with the arrows, Home and End.
 */
export function VolumeChart({ series, weekly }: { series: ArconteInsightsSlice[]; weekly: boolean }) {
  const [picked, setPicked] = useState<number | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  // Drawn at the measured width, so the axis text keeps its size on a phone.
  const [w, setW] = useState(W);
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const fit = () => setW(el.clientWidth || W);
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const last = series.length - 1;
  const sel = picked === null ? null : Math.min(picked, last);
  // What the keyboard reaches is said aloud; the pointer is not narrated.
  const [spoken, setSpoken] = useState('');
  const leave = () => {
    setPicked(null);
    setSpoken('');
  };
  // A tap keeps its day when the finger is lifted; touching elsewhere lets it go.
  useEffect(() => {
    if (picked === null) return;
    const outside = (ev: Event) => {
      if (!boxRef.current?.contains(ev.target as Node)) leave();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [picked]);
  const total = series.reduce((sum, s) => sum + s.total, 0);
  const p = pointsOf(series, w);
  const cur = sel === null ? null : p[sel];
  const unit = weekly ? 'la semana del' : 'el';
  const line = curve(p);
  const area = `${line} L ${p[last].x},${H - PB} L ${p[0].x},${H - PB} Z`;
  const step = Math.ceil(p.length / Math.max(2, Math.floor(w / 100)));
  const pickAt = (ev: React.PointerEvent<HTMLDivElement>) => {
    const box = ev.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    const x = ((ev.clientX - box.left) / box.width) * w;
    let best = 0;
    let dist = Infinity;
    p.forEach((q, i) => {
      const d = Math.abs(q.x - x);
      if (d < dist) {
        dist = d;
        best = i;
      }
    });
    setPicked(best);
    setSpoken('');
  };

  return (
    <div>
      <div className="mb-4 flex items-baseline gap-3">
        <span data-testid="volume-selected" className="font-mono text-3xl font-bold leading-9 tracking-tight">
          {formatNumber(cur ? cur.slice.total : total, 0, 0)}
        </span>
        <span className="text-xs font-semibold text-text-muted">
          {cur ? (
            <>
              documentos {unit} <strong className="font-semibold text-text-main">{isoToDmy(cur.slice.key)}</strong>
            </>
          ) : (
            'documentos en el período'
          )}
        </span>
      </div>
      <span role="status" className="sr-only">{spoken}</span>
      <div
        ref={boxRef}
        tabIndex={0}
        role="group"
        aria-label={`Gráfico de documentos recibidos ${weekly ? 'por semana' : 'por día'}: ${formatNumber(total, 0, 0)} en el período. Con las flechas izquierda y derecha recorrés los valores.`}
        // A finger goes over the days sideways and still scrolls the page up and down.
        className="touch-pan-y rounded-lg outline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        onPointerDown={pickAt}
        onPointerMove={pickAt}
        onPointerLeave={(ev) => {
          if (ev.pointerType !== 'touch') leave();
        }}
        onPointerCancel={leave}
        onBlur={leave}
        onKeyDown={(ev) => {
          // From no day, left starts at the last one and right at the first.
          const next = {
            ArrowLeft: sel === null ? last : sel - 1,
            ArrowRight: sel === null ? 0 : sel + 1,
            Home: 0,
            End: last,
          }[ev.key];
          if (next === undefined) return;
          ev.preventDefault();
          const to = Math.max(0, Math.min(last, next));
          setPicked(to);
          const { slice } = p[to];
          setSpoken(`${formatNumber(slice.total, 0, 0)} documentos ${unit} ${isoToDmy(slice.key)}`);
        }}
      >
        <svg viewBox={`0 0 ${w} ${H}`} aria-hidden="true" className="block h-auto w-full overflow-visible text-primary">
          <defs>
            <linearGradient id="arconte-volume-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.25" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0, 0.25, 0.5, 0.75, 1].map((f) => {
            const y = PT + f * (H - PT - PB);
            return <line key={f} x1={PX} x2={w - PX} y1={y} y2={y} className="stroke-border-subtle" strokeDasharray="4 4" />;
          })}
          <path d={area} fill="url(#arconte-volume-fill)" />
          <path d={line} fill="none" className="stroke-primary" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
          {cur ? (
            <>
              <line
                x1={cur.x}
                x2={cur.x}
                y1={PT}
                y2={H - PB}
                className="stroke-primary"
                strokeOpacity={0.4}
                strokeDasharray="3 3"
                strokeWidth={1.5}
              />
              <circle cx={cur.x} cy={cur.y} r={10} className="fill-primary" fillOpacity={0.15} />
              <circle cx={cur.x} cy={cur.y} r={5} className="fill-surface stroke-primary" strokeWidth={3} />
            </>
          ) : null}
          {p.map((q, i) =>
            (i % step === 0 && last - i >= step) || i === last ? (
              <text key={q.slice.key} x={q.x} y={H - 12} textAnchor="middle" className="fill-text-muted text-xs font-semibold">
                {isoToDmy(q.slice.key)}
              </text>
            ) : null,
          )}
        </svg>
      </div>
    </div>
  );
}

const STATUS_STYLE: Record<DocumentStatus, string> = {
  processing: 'bg-status-info',
  review: 'bg-status-warning',
  validated: 'bg-text-muted',
  approved: 'bg-status-success',
  exported: 'bg-primary',
  error: 'bg-status-danger',
  voided: 'bg-text-muted',
};

/** Documents per status: the total, and one bar each with its count and share of that total. */
export function StatusBars({ slices }: { slices: ArconteInsightsSlice[] }) {
  const total = slices.reduce((sum, s) => sum + s.total, 0);
  const bars = slices.map((s) => ({
    key: s.key,
    label: STATUS_LABEL[s.key as DocumentStatus] ?? s.key,
    value: s.total,
    detail: `${total ? formatNumber((s.total / total) * 100, 1, 1) : '0,0'}%`,
    amount: formatNumber(s.total, 0, 0),
    tone: STATUS_STYLE[s.key as DocumentStatus] ?? 'bg-text-muted',
  }));
  return (
    <div className="p-5">
      <p data-testid="status-total" className="mb-4 flex items-baseline gap-2">
        <b className="font-mono text-2xl font-bold leading-8 tabular-nums">{formatNumber(total, 0, 0)}</b>
        <span className="text-xs font-semibold text-text-muted">documentos</span>
      </p>
      <BarList bars={bars} label="Documentos por estado" max={total} layout="above" />
    </div>
  );
}

export function sourceLabel(key: string): string {
  return SOURCE_LONG_LABEL[key as DocumentSource] ?? key;
}
