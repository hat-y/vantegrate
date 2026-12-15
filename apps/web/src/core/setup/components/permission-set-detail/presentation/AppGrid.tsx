'use client';

import React from 'react';
import { SensiblePill } from '../ActionSwitchRow';

/**
 * One column template for every row of every app block (tab rows, action rows and their headers),
 * so the switches line up vertically across rows and across apps:
 * name | first switch («Puede abrirla» / «Permitido») | second switch («La ve en su menú»).
 */
export const GRID_ROW =
  'grid grid-cols-[minmax(0,1fr)_7rem_7rem] items-center gap-x-3 sm:grid-cols-[minmax(0,1fr)_8rem_9.5rem] sm:gap-x-4';

const PILL =
  'inline-flex min-h-11 min-w-24 items-center justify-center rounded-full border border-border-subtle px-3 text-sm font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60 aria-checked:border-primary aria-checked:bg-primary aria-checked:text-white aria-[checked=false]:bg-surface-alt aria-[checked=false]:text-text-muted sm:min-h-9';

/** The Activado / Desactivado switch, named either by `label` or by the id of a visible label. */
export function PillSwitch({
  label,
  labelledBy,
  checked,
  disabled,
  onChange,
}: {
  label?: string;
  labelledBy?: string;
  checked: boolean;
  disabled?: boolean;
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
      className={PILL}
    >
      {checked ? 'Activado' : 'Desactivado'}
    </button>
  );
}

const HEAD = 'text-center text-xs font-semibold leading-tight text-text-muted';

/** Header of an app block's tab rows. */
export function TabsHeader() {
  return (
    <div className={`${GRID_ROW} border-b border-border-subtle px-3 pb-2`} aria-hidden="true">
      <span className="text-xs font-semibold text-text-muted">Pestaña</span>
      <span className={HEAD}>Puede abrirla</span>
      <span className={HEAD}>La ve en su menú</span>
    </div>
  );
}

/** Header strip of a set of action rows: «Permitido» sits over the first switch column. */
export function ActionsHeader({ title }: { title: string }) {
  return (
    <div className={`${GRID_ROW} mt-2 rounded-lg bg-surface-alt px-3 py-1.5`}>
      <h4 className="text-xs font-semibold text-text-muted">{title}</h4>
      <span className={HEAD} aria-hidden="true">
        Permitido
      </span>
      <span />
    </div>
  );
}

/** An action as a grid row: name and one-line description, then one switch under «Permitido». */
export function GridActionRow({
  id,
  label,
  hint,
  note,
  checked,
  disabled,
  sensitive,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  /** Why the switch is blocked, shown under the description. */
  note?: string;
  checked: boolean;
  disabled?: boolean;
  sensitive?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className={`${GRID_ROW} min-h-16 border-t border-border-subtle px-3 py-3 first:border-t-0`}>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-text-main">
          <span id={`${id}-label`}>{label}</span>
          {sensitive ? <SensiblePill /> : null}
        </p>
        {hint ? <p className="text-sm text-text-muted">{hint}</p> : null}
        {note ? <p className="text-sm text-text-muted">{note}</p> : null}
      </div>
      <div className="flex justify-center">
        <PillSwitch labelledBy={`${id}-label`} checked={checked} disabled={disabled} onChange={onChange} />
      </div>
      <span />
    </div>
  );
}
