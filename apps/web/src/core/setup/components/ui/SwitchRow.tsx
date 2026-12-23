'use client';

import React from 'react';
import { SetupSwitch } from './SetupSwitch';

/** A setting that is on or off: label and hint on the left, the switch on the right. */
export function SwitchRow({
  id,
  label,
  badge,
  hint,
  note,
  error,
  checked,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  /** A pill next to the label (it is not part of the switch's name). */
  badge?: React.ReactNode;
  hint?: string;
  /** A second line under the hint, for example why it is blocked. */
  note?: string;
  error?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 border-t border-border-subtle py-3 first:border-t-0">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-text-main">
          <span id={`${id}-label`}>{label}</span>
          {badge}
        </p>
        {hint ? <p className="max-w-[56ch] text-sm text-text-muted">{hint}</p> : null}
        {note ? <p className="max-w-[56ch] text-sm text-text-muted">{note}</p> : null}
        {error ? (
          <p role="alert" className="text-sm font-medium text-status-danger">
            {error}
          </p>
        ) : null}
      </div>
      <SetupSwitch compact labelledBy={`${id}-label`} checked={checked} onChange={onChange} disabled={disabled} />
    </div>
  );
}
