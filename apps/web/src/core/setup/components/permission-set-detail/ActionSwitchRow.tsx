'use client';

import React from 'react';
import { SwitchRow } from '../ui';

/** «sensible»: the permission can delete data, expose other people's records or cannot be undone. */
export function SensiblePill() {
  return (
    <span className="inline-flex items-center rounded-full border border-status-warning bg-status-warning/15 px-2 py-0.5 text-xs font-semibold text-text-main">
      sensible
    </span>
  );
}

/**
 * `SwitchRow` for a permission: it can carry the «sensible» pill. Grant keys are never shown: `title`
 * is accepted for old callers but not rendered.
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
    <SwitchRow
      id={id}
      label={label}
      badge={sensitive ? <SensiblePill /> : undefined}
      hint={hint}
      checked={checked}
      onChange={onChange}
      disabled={disabled}
    />
  );
}
