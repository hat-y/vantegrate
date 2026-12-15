'use client';

import React from 'react';

/** A card of a Setup page: h2, one-line hint and optional actions in its header. */
export function SetupSection({
  id,
  title,
  hint,
  actions,
  children,
}: {
  id: string;
  title: string;
  hint?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`h-${id}`}
      className="space-y-4 rounded-xl border border-border-subtle bg-surface p-5"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id={`h-${id}`} className="font-display text-xl font-semibold text-text-main">
            {title}
          </h2>
          {hint ? <p className="mt-1 max-w-[65ch] text-sm text-text-muted">{hint}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </header>
      {children}
    </section>
  );
}
