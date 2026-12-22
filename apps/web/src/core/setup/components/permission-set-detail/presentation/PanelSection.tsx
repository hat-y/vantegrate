'use client';

import React from 'react';

/** The detail next to a `SetupPicker`: a named region with its own heading, inside the page card. */
export function PanelSection({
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
    <section id={id} aria-labelledby={`h-${id}`} className="min-w-0 space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id={`h-${id}`} className="font-display text-lg font-semibold text-text-main">
            {title}
          </h3>
          {hint ? <p className="mt-0.5 max-w-[65ch] text-sm text-text-muted">{hint}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </header>
      {children}
    </section>
  );
}

/** A disabled `<fieldset>`: every control inside is read-only, the picker outside still works. */
export function Lock({ locked, children }: { locked: boolean; children: React.ReactNode }) {
  if (!locked) return <>{children}</>;
  return (
    <fieldset disabled className="m-0 min-w-0 border-0 p-0">
      {children}
    </fieldset>
  );
}
