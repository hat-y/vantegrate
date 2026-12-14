'use client';

import React from 'react';

export interface TabSpec<T extends string> {
  id: T;
  label: string;
  icon?: React.ReactNode;
  /** A short flag next to the label ("Se pasa"). */
  flag?: string;
}

export const tabId = (prefix: string, id: string) => `${prefix}-tab-${id}`;
export const panelId = (prefix: string, id: string) => `${prefix}-panel-${id}`;

/**
 * Horizontal tabs (WAI-ARIA): arrows, Home and End move between them. The caller renders the
 * panels with `role="tabpanel"`, `id={panelId(prefix, id)}` and `aria-labelledby={tabId(prefix, id)}`.
 * 44 px high on a phone; the strip scrolls inside itself, never the page.
 */
export function Tabs<T extends string>({
  label,
  prefix,
  tabs,
  value,
  onChange,
}: {
  label: string;
  prefix: string;
  tabs: TabSpec<T>[];
  value: T;
  onChange: (next: T) => void;
}) {
  const onKeyDown = (e: React.KeyboardEvent, index: number) => {
    let next = -1;
    if (e.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    onChange(tabs[next].id);
    document.getElementById(tabId(prefix, tabs[next].id))?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className="flex overflow-x-auto border-b border-border-subtle bg-surface-alt px-2">
      {tabs.map((t, index) => {
        const selected = t.id === value;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={tabId(prefix, t.id)}
            aria-selected={selected}
            aria-controls={panelId(prefix, t.id)}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(t.id)}
            onKeyDown={(e) => onKeyDown(e, index)}
            className={`relative flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap px-3 text-sm font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary sm:min-h-10 ${
              selected
                ? 'text-primary after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:bg-primary'
                : 'text-text-muted hover:text-text-main'
            }`}
          >
            {t.icon}
            {t.label}
            {t.flag ? (
              <span className="rounded-full bg-status-danger/10 px-1.5 text-xs font-semibold text-status-danger">{t.flag}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/** Pick one of a few options (`aria-pressed` buttons in one bordered strip), 44 px on a phone. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { id: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full flex-wrap overflow-hidden rounded-lg border border-border-strong bg-surface">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={o.id === value}
          onClick={() => onChange(o.id)}
          className="min-h-11 border-r border-border-subtle px-3 text-xs font-semibold text-text-muted last:border-r-0 hover:bg-surface-alt focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary aria-pressed:bg-primary aria-pressed:text-white sm:min-h-9"
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const PILL_TONES = {
  warn: 'bg-status-warning/10 text-status-warning',
  ok: 'bg-status-success/10 text-status-success',
  info: 'bg-status-info/10 text-status-info',
  bad: 'bg-status-danger/10 text-status-danger',
  neutral: 'border border-border-subtle bg-surface-alt text-text-muted',
} as const;

export function StatusPill({ tone, children }: { tone: keyof typeof PILL_TONES; children: React.ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${PILL_TONES[tone]}`}>
      {children}
    </span>
  );
}
