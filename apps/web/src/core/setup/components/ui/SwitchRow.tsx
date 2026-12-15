'use client';

import React from 'react';

/** `role="switch"` row: label and hint on the left, Activado / Desactivado on the right. */
export function SwitchRow({
  id,
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 border-t border-border-subtle py-3 first:border-t-0">
      <div>
        <p id={`${id}-label`} className="text-sm font-semibold text-text-main">
          {label}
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
        className="inline-flex min-h-11 min-w-24 items-center justify-center rounded-full border border-border-subtle px-3 text-sm font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60 aria-checked:border-primary aria-checked:bg-primary aria-checked:text-white aria-[checked=false]:bg-surface-alt aria-[checked=false]:text-text-muted sm:min-h-9"
      >
        {checked ? 'Activado' : 'Desactivado'}
      </button>
    </div>
  );
}
