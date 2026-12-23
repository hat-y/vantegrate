'use client';

/**
 * Charts of Estadísticas, as small SVG components (the app has no chart library): an area chart
 * with a keyboard-reachable cursor, a donut with its legend and ranked bars. Colors are the
 * design-system tokens, through Tailwind classes (`stroke-primary`, `bg-status-info`...), never
 * a literal color.
 */

import { useLayoutEffect, useRef, useState } from 'react';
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

/** Documents received per day or week. Left/right arrows, Home and End move the cursor. */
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
  const sel = Math.min(picked ?? last, last);
  const total = series.reduce((sum, s) => sum + s.total, 0);
  const p = pointsOf(series, w);
  const cur = p[sel];
  const unit = weekly ? 'la semana del' : 'el';
  const line = curve(p);
  const area = `${line} L ${p[last].x},${H - PB} L ${p[0].x},${H - PB} Z`;
  const step = Math.ceil(p.length / Math.max(2, Math.floor(w / 100)));

  return (
    <div>
      <div className="mb-4 flex items-baseline gap-3">
        <span data-testid="volume-selected" className="font-mono text-3xl font-extrabold leading-9 tracking-tight">
          {formatNumber(cur.slice.total, 0, 0)}
        </span>
        <span className="text-xs font-semibold text-text-muted">
          documentos {unit} <strong className="font-semibold text-text-main">{isoToDmy(cur.slice.key)}</strong>
        </span>
      </div>
      <div
        ref={boxRef}
        tabIndex={0}
        role="group"
        aria-label={`Gráfico de documentos recibidos ${weekly ? 'por semana' : 'por día'}: ${formatNumber(total, 0, 0)} en el período. Con las flechas izquierda y derecha recorrés los valores.`}
        className="rounded-lg outline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        onMouseLeave={() => setPicked(null)}
        onMouseMove={(ev) => {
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
        }}
        onKeyDown={(ev) => {
          const next = { ArrowLeft: sel - 1, ArrowRight: sel + 1, Home: 0, End: last }[ev.key];
          if (next === undefined) return;
          ev.preventDefault();
          setPicked(Math.max(0, Math.min(last, next)));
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

const STATUS_STYLE: Record<DocumentStatus, { stroke: string; dot: string; chip: string }> = {
  processing: { stroke: 'stroke-status-info', dot: 'bg-status-info', chip: 'bg-status-info-soft text-status-info' },
  review: { stroke: 'stroke-status-warning', dot: 'bg-status-warning', chip: 'bg-status-warning-soft text-status-warning' },
  validated: { stroke: 'stroke-text-muted', dot: 'bg-text-muted', chip: 'bg-surface-alt text-text-muted' },
  approved: { stroke: 'stroke-status-success', dot: 'bg-status-success', chip: 'bg-status-success-soft text-status-success' },
  exported: { stroke: 'stroke-primary', dot: 'bg-primary', chip: 'bg-primary-soft text-primary' },
  error: { stroke: 'stroke-status-danger', dot: 'bg-status-danger', chip: 'bg-status-danger-soft text-status-danger' },
  voided: { stroke: 'stroke-text-muted', dot: 'bg-text-muted', chip: 'bg-surface-alt text-text-muted' },
};

/** Documents per status: donut and legend with counts and share. */
export function StatusDonut({ slices }: { slices: ArconteInsightsSlice[] }) {
  const total = slices.reduce((sum, s) => sum + s.total, 0);
  const R = 40;
  const C = 2 * Math.PI * R;
  const gap = 1.2;
  const offsets = slices.map((_, i) =>
    slices.slice(0, i).reduce((sum, s) => sum + (total ? s.total / total : 0) * C, 0),
  );
  const label = `Documentos por estado: ${slices.map((s) => `${STATUS_LABEL[s.key as DocumentStatus] ?? s.key} ${s.total}`).join(', ')}`;
  return (
    <div className="flex flex-1 flex-col items-center gap-6 p-6">
      <div className="relative size-44">
        <svg viewBox="0 0 100 100" role="img" aria-label={label} className="size-full -rotate-90">
          {slices.map((s, i) => {
            const style = STATUS_STYLE[s.key as DocumentStatus];
            const share = total ? s.total / total : 0;
            const len = Math.max(0, share * C - gap);
            const node = style && s.total > 0 ? (
              <circle
                key={s.key}
                cx={50}
                cy={50}
                r={R}
                fill="none"
                strokeWidth={12}
                className={style.stroke}
                strokeDasharray={`${len} ${C - len}`}
                strokeDashoffset={-offsets[i]}
              >
                <title>{`${STATUS_LABEL[s.key as DocumentStatus]}: ${s.total}`}</title>
              </circle>
            ) : null;
            return node;
          })}
          {total === 0 ? <circle cx={50} cy={50} r={R} fill="none" strokeWidth={12} className="stroke-surface-alt" /> : null}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <b className="font-mono text-2xl font-extrabold leading-6">{formatNumber(total, 0, 0)}</b>
          <span className="mt-1 text-[10px] font-semibold uppercase leading-3 tracking-wider text-text-muted">Documentos</span>
        </div>
      </div>
      <ul className="m-0 flex w-full list-none flex-col gap-1 border-t border-border-subtle p-0 pt-2">
        {slices.map((s) => {
          const style = STATUS_STYLE[s.key as DocumentStatus];
          return (
            <li key={s.key} className="flex items-center justify-between rounded-lg px-2 py-1.5 hover:bg-surface-alt">
              <span className="flex items-center gap-2.5 text-xs font-semibold">
                <span aria-hidden="true" className={`size-3 flex-none rounded-full ${style?.dot ?? 'bg-text-muted'}`} />
                {STATUS_LABEL[s.key as DocumentStatus] ?? s.key}
              </span>
              <span className="flex items-center gap-2">
                <span className="font-mono text-xs font-bold">{formatNumber(s.total, 0, 0)}</span>
                <span className={`min-w-[46px] rounded px-2 py-0.5 text-center text-[10px] font-bold ${style?.chip ?? ''}`}>
                  {total ? formatNumber((s.total / total) * 100, 1, 1) : '0,0'}%
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Ranked horizontal bars: `value` sizes the bar, `detail` and `amount` are the texts around it. */
export interface Bar {
  key: string;
  label: string;
  value: number;
  detail: string;
  amount?: string;
}

export function BarList({ bars, label }: { bars: Bar[]; label: string }) {
  const max = Math.max(1, ...bars.map((b) => b.value));
  return (
    <ul aria-label={label} className="m-0 flex list-none flex-col gap-4 p-5">
      {bars.map((b) => (
        <li key={b.key}>
          <div className="mb-1.5 flex justify-between gap-2 text-xs leading-4">
            <b className="min-w-0 truncate font-semibold">{b.label}</b>
            <span className="whitespace-nowrap text-text-muted">{b.detail}</span>
          </div>
          <div className="flex items-center gap-3">
            <div aria-hidden="true" className="h-2.5 flex-1 overflow-hidden rounded-full bg-surface-alt">
              <i className="block h-full rounded-full bg-primary" style={{ width: `${Math.max(2, (b.value / max) * 100)}%` }} />
            </div>
            {b.amount ? <span className="min-w-[92px] text-right font-mono text-xs font-bold">{b.amount}</span> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function sourceLabel(key: string): string {
  return SOURCE_LONG_LABEL[key as DocumentSource] ?? key;
}
