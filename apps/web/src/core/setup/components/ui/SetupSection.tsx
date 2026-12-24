'use client';

import React from 'react';

const BOX = 'rounded-xl border border-border-subtle bg-surface p-4 sm:p-5';

/**
 * A titled block of a Setup page: h2, one-line hint and optional actions. `card` keeps them inside
 * the white box; `split` puts them on the left of it, aligned with the page title (stacked on narrow
 * widths). `box={false}` (split only) is for content that brings its own box, a `SetupList`.
 */
export function SetupSection({
  id,
  title,
  hint,
  actions,
  layout = 'card',
  box = true,
  children,
}: {
  id: string;
  title: string;
  hint?: string;
  actions?: React.ReactNode;
  layout?: 'card' | 'split';
  box?: boolean;
  children: React.ReactNode;
}) {
  const split = layout === 'split';
  const header = (
    <header
      className={
        split
          ? 'space-y-2 @[720px]/workspace:pt-5'
          : 'flex flex-wrap items-start justify-between gap-3'
      }
    >
      <div>
        <h2 id={`h-${id}`} className="font-display text-base font-semibold text-primary [overflow-wrap:anywhere]">
          {title}
        </h2>
        {hint ? <p className="mt-1 max-w-[56ch] text-sm text-text-muted">{hint}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
  if (!split) {
    return (
      <section id={id} aria-labelledby={`h-${id}`} data-setup-box="" className={`space-y-4 ${BOX}`}>
        {header}
        {children}
      </section>
    );
  }
  return (
    <section
      id={id}
      aria-labelledby={`h-${id}`}
      className="grid scroll-mt-4 gap-3 border-t border-border-subtle pt-6 [header+&]:border-t-0 [header+&]:pt-0 @[720px]/workspace:grid-cols-[260px_minmax(0,1fr)] @[720px]/workspace:gap-7"
    >
      {header}
      {box ? (
        <div data-setup-box="" className={`min-w-0 space-y-4 ${BOX}`}>
          {children}
        </div>
      ) : (
        <div className="min-w-0">{children}</div>
      )}
    </section>
  );
}
