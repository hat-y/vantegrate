'use client';

import React from 'react';

export type SetupPickerItem = {
  id: string;
  label: string;
  /** Short state on the right («7 de 14», «Solo ver»). */
  badge?: string;
  hint?: string;
  dirty?: boolean;
};

/**
 * Chooses what the panel next to it shows: a list on a laptop, one native select on a phone, so the
 * panel is never pushed below a long list.
 */
export function SetupPicker({
  id,
  label,
  items,
  value,
  onChange,
}: {
  id: string;
  /** Plural name of the items («Apps», «Objetos»). */
  label: string;
  items: ReadonlyArray<SetupPickerItem>;
  value: string | undefined;
  onChange: (id: string) => void;
}) {
  return (
    <div className="min-w-0">
      <div className="lg:hidden">
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        <select
          id={id}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          className="setup-select min-h-11 w-full rounded-lg border border-border-subtle bg-surface px-3 py-1 text-sm font-semibold text-text-main focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
        >
          {items.some((item) => item.id === value) ? null : (
            // A search can leave the open one out: say it instead of showing another as chosen.
            <option value={value ?? ''} disabled>
              {items.length === 1 ? 'Hay 1 resultado: elegilo acá' : `Hay ${items.length} resultados: elegí uno`}
            </option>
          )}
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {`${item.label}${item.badge ? ` (${item.badge})` : ''}${item.dirty ? ', sin guardar' : ''}`}
            </option>
          ))}
        </select>
      </div>
      <ul aria-label={label} className="hidden space-y-1 lg:block">
        {items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              aria-pressed={value === item.id}
              onClick={() => onChange(item.id)}
              className="flex w-full flex-col gap-1 rounded-lg border border-border-subtle bg-surface p-3 text-left transition-colors hover:bg-surface-workspace/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary aria-pressed:border-primary aria-pressed:bg-primary-soft"
            >
              <span className="flex w-full items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-sm font-semibold text-text-main">
                  {item.label}
                  {item.dirty ? (
                    <>
                      <span aria-hidden="true" className="size-2 rounded-full bg-status-warning" />
                      <span className="sr-only"> (con cambios sin guardar)</span>
                    </>
                  ) : null}
                </span>
                {item.badge ? (
                  <span className="shrink-0 rounded-full border border-border-subtle bg-surface-alt px-2 py-0.5 text-xs font-semibold text-text-main">
                    {item.badge}
                  </span>
                ) : null}
              </span>
              {item.hint ? <span className="text-sm text-text-muted">{item.hint}</span> : null}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
