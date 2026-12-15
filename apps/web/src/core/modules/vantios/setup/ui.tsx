'use client';

import React from 'react';

export const btn =
  'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface px-3 py-1.5 text-xs font-semibold text-text-main transition-colors hover:bg-surface-alt focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60';
export const btnPrimary =
  'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted disabled:opacity-100 disabled:shadow-none';
export const inputClass =
  'min-h-9 w-full rounded-lg border border-border-subtle bg-surface px-3 py-1.5 text-sm text-text-main focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary aria-[invalid=true]:border-status-danger disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted';
/** The same controls at 44 px on a phone (DESIGN.md §3), 36 px from `sm` up. */
export const btnTouch = btn.replace('min-h-9', 'min-h-11 sm:min-h-9');
export const btnPrimaryTouch = btnPrimary.replace('min-h-9', 'min-h-11 sm:min-h-9');
export const inputTouch = inputClass.replace('min-h-9', 'min-h-11 sm:min-h-9');
/** The card of the Consumo y topes page (and of the Modelos section inside it). */
export const cardClass = 'rounded-xl border border-border-subtle bg-surface p-4 shadow-sm sm:px-5';
export const sectionClass = 'space-y-4 rounded-xl border border-border-subtle bg-surface p-5';

export function Section({
  id,
  title,
  description,
  children,
  aside,
}: {
  id: string;
  title: string;
  description?: string;
  children: React.ReactNode;
  aside?: React.ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`h-${id}`} className={sectionClass}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id={`h-${id}`} className="font-display text-xl font-semibold text-text-main">
            {title}
          </h2>
          {description ? <p className="mt-1 max-w-[65ch] text-sm text-text-muted">{description}</p> : null}
        </div>
        {aside}
      </header>
      {children}
    </section>
  );
}

/** A labelled field with its hint and, when the server or the form refused it, its error. */
export function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  children: (aria: { id: string; 'aria-describedby': string; 'aria-invalid': boolean }) => React.ReactNode;
}) {
  const describedBy = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ');
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-semibold text-text-main">
        {label}
      </label>
      {children({ id, 'aria-describedby': describedBy, 'aria-invalid': Boolean(error) })}
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs font-medium text-status-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** `role="switch"` row: label and hint on the left, the switch on the right. */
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
        {hint ? <p className="text-xs text-text-muted">{hint}</p> : null}
      </div>
      <Switch
        labelledBy={`${id}-label`}
        checked={checked}
        onChange={onChange}
        disabled={disabled}
      />
    </div>
  );
}

/** The on/off button of a row; the caller names it (`labelledBy` or `ariaLabel`). */
export function Switch({
  checked,
  onChange,
  disabled,
  labelledBy,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  labelledBy?: string;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="inline-flex min-h-11 min-w-24 items-center justify-center rounded-full border border-border-subtle px-3 text-xs sm:min-h-9 font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60 aria-checked:border-primary aria-checked:bg-primary aria-checked:text-white aria-[checked=false]:bg-surface-alt aria-[checked=false]:text-text-muted"
    >
      {checked ? 'Activado' : 'Desactivado'}
    </button>
  );
}
