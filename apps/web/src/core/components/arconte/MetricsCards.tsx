'use client';

interface MetricsCardsProps {
  modelName: string;
  /**
   * `costUsd` arrives as a STRING from the backend (Postgres `numeric(12,8)`
   * is serialized as a string to preserve precision). The component
   * accepts string | number defensively.
   */
  costUsd: number | string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  latencyMs: number | null;
}

/**
 * Coerce a value that might arrive as a number, a numeric string, or null.
 * Returns null for null/undefined/NaN — the formatter treats null as the
 * missing-data glyph ('—').
 */
function asNumber(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

function fmtUSD(n: number | string | null): string {
  const num = asNumber(n);
  if (num === null) return '—';
  return `$${num.toFixed(num < 0.01 ? 6 : 4)}`;
}

function fmtNum(n: number | null): string {
  return n === null ? '—' : n.toLocaleString('es-AR');
}

function fmtLatency(ms: number | null): string {
  return ms === null ? '—' : `${(ms / 1000).toFixed(2)} s`;
}

const cardClass = 'flex flex-col gap-1 rounded-xl border border-border-subtle bg-gradient-to-b from-surface to-surface-alt px-3 py-2.5';
const labelClass = 'text-[0.65rem] font-bold uppercase tracking-wider text-text-muted';
const valueClass = 'text-base font-bold font-display text-text-main';

export function MetricsCards({ modelName, costUsd, promptTokens, completionTokens, latencyMs }: MetricsCardsProps) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="m-0 text-sm font-semibold text-text-main truncate">{modelName}</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className={cardClass}><span className={labelClass}>Costo USD</span><span className={valueClass}>{fmtUSD(costUsd)}</span></div>
        <div className={cardClass}><span className={labelClass}>Tokens entrada</span><span className={valueClass}>{fmtNum(promptTokens)}</span></div>
        <div className={cardClass}><span className={labelClass}>Tokens salida</span><span className={valueClass}>{fmtNum(completionTokens)}</span></div>
        <div className={cardClass}><span className={labelClass}>Latencia</span><span className={valueClass}>{fmtLatency(latencyMs)}</span></div>
      </div>
    </div>
  );
}
