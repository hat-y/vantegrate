'use client';

import React from 'react';

/** A labelled control with its hint and, when it was refused, its error; `children` gets the aria props to spread on the control. */
export function SetupField({
  id,
  label,
  hint,
  warning,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  /** Something to look at that does not stop anything. */
  warning?: string;
  error?: string;
  children: (aria: {
    id: string;
    'aria-describedby': string | undefined;
    'aria-invalid': boolean;
  }) => React.ReactNode;
}) {
  const describedBy =
    [hint ? `${id}-hint` : '', warning ? `${id}-warning` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-semibold text-text-main">
        {label}
      </label>
      {children({ id, 'aria-describedby': describedBy, 'aria-invalid': Boolean(error) })}
      {hint ? (
        <p id={`${id}-hint`} className="max-w-[56ch] text-sm text-text-muted">
          {hint}
        </p>
      ) : null}
      {warning ? (
        <p id={`${id}-warning`} className="max-w-[56ch] text-sm font-medium text-status-warning">
          {warning}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-sm font-medium text-status-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
