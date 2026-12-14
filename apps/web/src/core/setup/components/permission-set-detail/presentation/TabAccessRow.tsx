'use client';

import React from 'react';

const PILL =
  'inline-flex min-h-11 min-w-24 shrink-0 items-center justify-center rounded-full border border-border-subtle px-3 text-sm font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60 aria-checked:border-primary aria-checked:bg-primary aria-checked:text-white aria-[checked=false]:bg-surface-alt aria-[checked=false]:text-text-muted sm:min-h-9';

function TabSwitch({
  id,
  label,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-3">
      <span id={`${id}-label`} className="text-sm text-text-main">
        {label}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-label`}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={PILL}
      >
        {checked ? 'Activado' : 'Desactivado'}
      </button>
    </div>
  );
}

/** A tab of an app as one row: its name and the two switches «Puede abrirla» / «La ve en su menú». */
export function TabAccessRow({
  id,
  label,
  available,
  visible,
  onAvailable,
  onVisible,
  children,
}: {
  id: string;
  label: string;
  available: boolean;
  visible: boolean;
  onAvailable: (next: boolean) => void;
  onVisible: (next: boolean) => void;
  children?: React.ReactNode;
}) {
  return (
    <div role="group" aria-label={label} className="border-t border-border-subtle py-3 first:border-t-0">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <h3 className="text-base font-semibold text-text-main">{label}</h3>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <TabSwitch id={`${id}-open`} label="Puede abrirla" checked={available} onChange={onAvailable} />
          <TabSwitch id={`${id}-menu`} label="La ve en su menú" checked={visible} disabled={!available} onChange={onVisible} />
        </div>
      </div>
      {children}
    </div>
  );
}
