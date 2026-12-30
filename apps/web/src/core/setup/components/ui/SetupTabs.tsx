'use client';

import React from 'react';

export interface SetupTabSpec<T extends string> {
  id: T;
  label: string;
  /** Shows a dot on the tab: this tab holds unsaved changes. */
  dirty?: boolean;
}

export const setupTabId = (prefix: string, id: string) => `${prefix}-tab-${id}`;
export const setupPanelId = (prefix: string, id: string) => `${prefix}-panel-${id}`;

/**
 * Accessible tablist (arrows, Home, End). A tab with unsaved changes carries a dot and the text
 * «con cambios sin guardar» for screen readers. The caller renders each panel with
 * `role="tabpanel"`, `id={setupPanelId(prefix, id)}` and `aria-labelledby={setupTabId(prefix, id)}`.
 */
export function SetupTabs<T extends string>({
  label,
  prefix,
  tabs,
  value,
  onChange,
}: {
  label: string;
  prefix: string;
  tabs: SetupTabSpec<T>[];
  value: T;
  onChange: (next: T) => void;
}) {
  const onKeyDown = (ev: React.KeyboardEvent, index: number) => {
    let next = -1;
    if (ev.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (ev.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
    else if (ev.key === 'Home') next = 0;
    else if (ev.key === 'End') next = tabs.length - 1;
    if (next < 0) return;
    ev.preventDefault();
    onChange(tabs[next].id);
    document.getElementById(setupTabId(prefix, tabs[next].id))?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label={label}
      className="flex gap-1 overflow-x-auto border-b border-border-subtle"
    >
      {tabs.map((t, index) => {
        const selected = t.id === value;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={setupTabId(prefix, t.id)}
            aria-selected={selected}
            aria-controls={setupPanelId(prefix, t.id)}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(t.id)}
            onKeyDown={(ev) => onKeyDown(ev, index)}
            className={`relative flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap px-4 max-sm:px-2 text-sm font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary ${
              selected
                ? 'text-primary after:absolute after:inset-x-0 after:bottom-0 after:h-1 after:bg-panel-accent'
                : 'text-text-muted hover:text-text-main'
            }`}
          >
            {t.label}
            {t.dirty ? (
              <>
                <span aria-hidden="true" className="h-2 w-2 rounded-full bg-status-warning" />
                <span className="sr-only">, con cambios sin guardar</span>
              </>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
