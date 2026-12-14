'use client';

import React from 'react';

/** «sensible»: the permission can delete data, expose other people's records or cannot be undone. */
export function SensiblePill() {
  return (
    <span className="inline-flex items-center rounded-full border border-status-warning bg-status-warning/15 px-2 py-0.5 text-xs font-semibold text-text-main">
      sensible
    </span>
  );
}

/**
 * Same switch as `SwitchRow`, for rows whose title carries a «sensible» pill (the shared row only
 * takes a plain string label). Technical text (grant keys) is never shown: `title` is accepted for
 * old callers but not rendered.
 */
export function ActionSwitchRow({
  id,
  label,
  hint,
  checked,
  onChange,
  disabled,
  sensitive = false,
}: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  sensitive?: boolean;
  /** Ignored: grant keys and the like are not user-facing text. */
  title?: string;
}) {
  return (
    <div
      className="flex items-center justify-between gap-4 border-t border-border-subtle py-3 first:border-t-0"
    >
      <div>
        <p id={`${id}-label`} className="flex flex-wrap items-center gap-2 text-sm font-semibold text-text-main">
          {label}
          {sensitive ? <SensiblePill /> : null}
        </p>
        {hint ? <p className="text-sm text-text-muted">{hint}</p> : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-label`}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="inline-flex min-h-11 min-w-24 shrink-0 items-center justify-center rounded-full border border-border-subtle px-3 text-sm font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60 aria-checked:border-primary aria-checked:bg-primary aria-checked:text-white aria-[checked=false]:bg-surface-alt aria-[checked=false]:text-text-muted sm:min-h-9"
      >
        {checked ? 'Activado' : 'Desactivado'}
      </button>
    </div>
  );
}
