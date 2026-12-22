'use client';

import React from 'react';

/**
 * The navy panel that sums a page up (one per page): icon, headline, a state and, under them, the
 * figures and the chart.
 */
export function SetupPanel({
  id,
  title,
  subtitle,
  icon,
  status,
  children,
}: {
  id: string;
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  status?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <section
      aria-labelledby={`h-${id}`}
      data-setup-panel="navy"
      className="rounded-xl bg-panel p-5 text-panel-fg sm:p-7"
    >
      <header className="flex flex-wrap items-center gap-4">
        {icon ? (
          <span aria-hidden="true" className="grid size-14 shrink-0 place-items-center rounded-xl bg-surface">
            {icon}
          </span>
        ) : null}
        <div className="min-w-0 flex-1 basis-48">
          <h2 id={`h-${id}`} className="font-display text-2xl font-bold tabular-nums">
            {title}
          </h2>
          {subtitle ? <p className="text-sm text-panel-muted">{subtitle}</p> : null}
        </div>
        {status ? (
          <span className="rounded-full bg-panel-line px-3 py-1 text-sm font-semibold">{status}</span>
        ) : null}
      </header>
      {children}
    </section>
  );
}

/** The row of figures of a panel: two per row on a phone, four from `lg`. */
export function SetupPanelStats({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-5 grid grid-cols-2 gap-x-4 gap-y-5 border-t border-panel-line pt-5 @[720px]/workspace:grid-cols-4">
      {children}
    </div>
  );
}

export function SetupPanelStat({
  label,
  value,
  hint,
  children,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  /** Between the label and the hint, for example a bar. */
  children?: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 border-panel-line @[720px]/workspace:border-l @[720px]/workspace:pl-4 @[720px]/workspace:first:border-l-0 @[720px]/workspace:first:pl-0">
      <span className="font-display text-3xl font-bold tabular-nums [overflow-wrap:anywhere]">{value}</span>
      <span className="text-sm">{label}</span>
      {children}
      {hint ? <span className="text-sm text-panel-muted">{hint}</span> : null}
    </div>
  );
}
