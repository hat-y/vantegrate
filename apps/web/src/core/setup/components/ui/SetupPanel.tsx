'use client';

import React from 'react';

/**
 * The navy panel that sums a page up (one per page): icon, headline, a state or an action and, under
 * them, the figures and the chart.
 */
export function SetupPanel({
  id,
  eyebrow,
  title,
  subtitle,
  icon,
  status,
  action,
  children,
}: {
  id: string;
  /** What the headline is, over it. */
  eyebrow?: string;
  title: React.ReactNode;
  subtitle?: string;
  icon?: React.ReactNode;
  status?: React.ReactNode;
  action?: React.ReactNode;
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
          {eyebrow ? <p className="text-sm text-panel-muted">{eyebrow}</p> : null}
          <h2 id={`h-${id}`} className="font-display text-2xl font-bold tabular-nums">
            {title}
          </h2>
          {subtitle ? <p className="text-sm text-panel-muted">{subtitle}</p> : null}
        </div>
        {status ? (
          <span className="rounded-full bg-panel-line px-3 py-1 text-sm font-semibold">{status}</span>
        ) : null}
        {action}
      </header>
      {children}
    </section>
  );
}

/** The same navy block split in one column per thing it sums up, stacked on narrow widths. */
export function SetupPanelColumns({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section
      aria-label={label}
      data-setup-panel="navy"
      className="grid divide-y divide-panel-line rounded-xl bg-panel p-5 text-panel-fg sm:p-7 @[720px]/workspace:auto-cols-fr @[720px]/workspace:grid-flow-col @[720px]/workspace:divide-x @[720px]/workspace:divide-y-0 [&>*]:py-5 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0 @[720px]/workspace:[&>*]:px-6 @[720px]/workspace:[&>*]:py-0 @[720px]/workspace:[&>*:first-child]:pl-0 @[720px]/workspace:[&>*:last-child]:pr-0"
    >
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
  hint?: React.ReactNode;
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

/** Facts under the headline of a panel: name over value, two per row on a phone, four on a computer. */
export function SetupPanelFacts({ facts }: { facts: ReadonlyArray<readonly [label: string, value: React.ReactNode]> }) {
  return (
    <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-panel-line pt-5 @[720px]/workspace:grid-cols-4">
      {facts.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-sm text-panel-muted">{label}</dt>
          <dd className="mt-1 font-semibold [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
