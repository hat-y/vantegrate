'use client';

import React from 'react';

/**
 * The one on/off control of Setup: a track with its thumb and the word Activado / Desactivado. Name it
 * with `label`, or with `labelledBy` when a visible text names it. `compact` drops the word on a phone,
 * for rows with more than one switch.
 */
export function SetupSwitch({
  label,
  labelledBy,
  checked,
  disabled,
  compact = false,
  onChange,
}: {
  label?: string;
  labelledBy?: string;
  checked: boolean;
  disabled?: boolean;
  compact?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-labelledby={label ? undefined : labelledBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-lg px-1 text-sm font-medium text-text-muted transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60 aria-checked:text-text-main sm:min-h-9"
    >
      <span
        aria-hidden="true"
        className={`flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors ${checked ? 'bg-primary' : 'bg-text-muted/60'}`}
      >
        <span
          className={`size-4 rounded-full bg-surface shadow-sm transition-transform ${checked ? 'translate-x-4' : ''}`}
        />
      </span>
      <span className={`w-[5.25rem] text-left ${compact ? 'hidden sm:inline' : ''}`}>
        {checked ? 'Activado' : 'Desactivado'}
      </span>
    </button>
  );
}
