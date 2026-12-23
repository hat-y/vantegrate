'use client';

import React from 'react';

/** Pick one of a few options (`aria-pressed` buttons in one bordered strip), 44 px on a phone. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { id: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full flex-wrap overflow-hidden rounded-lg border border-border-strong bg-surface">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={o.id === value}
          onClick={() => onChange(o.id)}
          className="min-h-11 border-r border-border-subtle px-3 text-xs font-semibold text-text-muted last:border-r-0 hover:bg-surface-alt focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary aria-pressed:bg-primary aria-pressed:text-white sm:min-h-9"
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const PILL_TONES = {
  warn: 'bg-status-warning-soft text-status-warning',
  ok: 'bg-status-success/10 text-status-success',
  info: 'bg-status-info/10 text-status-info',
  bad: 'bg-status-danger/10 text-status-danger',
  neutral: 'border border-border-subtle bg-surface-alt text-text-muted',
} as const;

export function StatusPill({ tone, children }: { tone: keyof typeof PILL_TONES; children: React.ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-3 py-0.5 text-xs font-semibold ${PILL_TONES[tone]}`}>
      {children}
    </span>
  );
}
