import React from 'react';

/** A ranked horizontal bar: `value` sizes it; the rest are the texts around it. */
export interface BarItem {
  key: string;
  label: React.ReactNode;
  value: number;
  detail?: string;
  amount?: string;
  /** A second line under the bar (`above` layout). */
  note?: string;
  /** Background class of this bar (a design-system token); `bg-primary` when omitted. */
  tone?: string;
}

/**
 * Straight horizontal bars. Each is drawn against `max` (the largest value when omitted).
 * `beside` puts the amount next to the bar; `above` puts it over the bar, at the right.
 */
export function BarList({
  bars,
  label,
  max,
  layout = 'beside',
}: {
  bars: BarItem[];
  label: string;
  max?: number;
  layout?: 'beside' | 'above';
}) {
  const top = Math.max(1, max ?? Math.max(0, ...bars.map((b) => b.value)));
  // A small value keeps a visible sliver; nothing draws nothing.
  const width = (value: number) => (value > 0 ? `${Math.max(2, (value / top) * 100)}%` : '0');
  if (layout === 'above') {
    return (
      <ul aria-label={label} className="flex list-none flex-col gap-4 p-0">
        {bars.map((b) => (
          <li key={b.key}>
            <div className="mb-2 flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0">
                <span className="font-semibold text-text-main">{b.label}</span>
                {b.detail ? <span className="ml-2 text-text-muted">{b.detail}</span> : null}
              </span>
              {b.amount ? (
                <span className="whitespace-nowrap font-bold tabular-nums text-text-main">{b.amount}</span>
              ) : null}
            </div>
            <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-surface-alt">
              <i className={`block h-full rounded-full ${b.tone ?? 'bg-primary'}`} style={{ width: width(b.value) }} />
            </div>
            {b.note ? <p className="mt-1 text-xs tabular-nums text-text-muted">{b.note}</p> : null}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <ul aria-label={label} className="flex list-none flex-col gap-4 p-5">
      {bars.map((b) => (
        <li key={b.key}>
          <div className="mb-1.5 flex justify-between gap-2 text-xs leading-4">
            <b className="min-w-0 truncate font-semibold">{b.label}</b>
            <span className="whitespace-nowrap text-text-muted">{b.detail}</span>
          </div>
          <div className="flex items-center gap-3">
            <div aria-hidden="true" className="h-2.5 flex-1 overflow-hidden rounded-full bg-surface-alt">
              <i className={`block h-full rounded-full ${b.tone ?? 'bg-primary'}`} style={{ width: width(b.value) }} />
            </div>
            {b.amount ? <span className="min-w-[92px] text-right font-mono text-xs font-bold">{b.amount}</span> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}
