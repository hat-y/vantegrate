'use client';

import React from 'react';
import { SetupSwitch, SwitchRow } from '../../ui';
import { SensiblePill } from '../ActionSwitchRow';

/** Columns of the tabs of an app: name | «Puede abrirla» | «La ve en su menú». */
export const GRID_ROW =
  'grid grid-cols-[minmax(0,1fr)_4.5rem_4.5rem] items-center gap-x-2 sm:grid-cols-[minmax(0,1fr)_9rem_9rem] sm:gap-x-4';

const HEAD = 'text-center text-xs font-semibold leading-tight text-text-muted';

/** Header of the tabs of an app. */
export function TabsHeader() {
  return (
    <div className={`${GRID_ROW} rounded-lg bg-surface-alt px-3 py-2`} aria-hidden="true">
      <span className="text-xs font-semibold text-text-muted">Pestaña</span>
      <span className={HEAD}>Puede abrirla</span>
      <span className={HEAD}>La ve en su menú</span>
    </div>
  );
}

/** The switch of one of those columns: without its word on a phone, the header already names it. */
export function ColumnSwitch(props: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex justify-center">
      <SetupSwitch {...props} compact />
    </div>
  );
}

/** The actions of one tab, or of the app itself, under one title. */
export function ActionGroup({
  title,
  warning,
  children,
}: {
  title: string;
  warning?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div role="group" aria-label={title}>
      <h4 className="rounded-lg bg-surface-alt px-3 py-2 text-xs font-semibold text-text-muted">{title}</h4>
      {warning}
      <div className="px-3">{children}</div>
    </div>
  );
}

/** One action: name and one-line description on the left, its switch on the right. */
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
    <SwitchRow
      id={id}
      label={label}
      badge={sensitive ? <SensiblePill /> : undefined}
      hint={hint}
      note={note}
      checked={checked}
      disabled={disabled}
      onChange={onChange}
    />
  );
}
