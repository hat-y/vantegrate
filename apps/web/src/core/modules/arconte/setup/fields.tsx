'use client';

import React from 'react';
import { SwitchRow, setupInput } from '@/core/setup/components/ui';
import type { Editor, NumberKey } from './editor';

/** A titled group of settings: the heading over its white box. */
export function Block({
  id,
  title,
  hint,
  children,
}: {
  id: string;
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={`h-${id}`} className="space-y-3">
      <header>
        <h2 id={`h-${id}`} className="font-display text-base font-semibold text-primary">
          {title}
        </h2>
        {hint ? <p className="mt-1 max-w-[56ch] text-sm text-text-muted">{hint}</p> : null}
      </header>
      <div data-setup-box="" className="rounded-xl border border-border-subtle bg-surface p-4 sm:p-5 [&>div:first-child]:pt-0 [&>div:last-child]:pb-0">
        {children}
      </div>
    </section>
  );
}

export function featureOn(editor: Editor, name: string): boolean {
  return editor.edits.features[name] ?? editor.settings.features[name] ?? false;
}

export function FeatureSwitch({
  editor,
  name,
  label,
  hint,
}: {
  editor: Editor;
  name: string;
  label: string;
  hint?: string;
}) {
  return (
    <SwitchRow
      id={`arconte-${name}`}
      label={label}
      hint={hint}
      error={editor.errorAt(`/features/${name}`)}
      checked={featureOn(editor, name)}
      disabled={editor.readOnly}
      onChange={(on) => editor.setEdits((e) => ({ ...e, features: { ...e.features, [name]: on } }))}
    />
  );
}

/** A setting with a value: its name on the left, the control on the right (under it on a phone). */
function ValueRow({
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
  children: (aria: {
    id: string;
    'aria-describedby': string | undefined;
    'aria-invalid': boolean;
  }) => React.ReactNode;
}) {
  const describedBy =
    [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border-subtle py-3 first:border-t-0 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1 basis-56">
        <label htmlFor={id} className="block text-sm font-semibold text-text-main">
          {label}
        </label>
        {hint ? (
          <p id={`${id}-hint`} className="max-w-[56ch] text-sm text-text-muted">
            {hint}
          </p>
        ) : null}
        {error ? (
          <p id={`${id}-error`} role="alert" className="text-sm font-medium text-status-danger">
            {error}
          </p>
        ) : null}
      </div>
      {children({ id, 'aria-describedby': describedBy, 'aria-invalid': Boolean(error) })}
    </div>
  );
}

export function NumberSetting({
  editor,
  name,
  label,
  unit,
  hint,
}: {
  editor: Editor;
  name: NumberKey;
  label: string;
  unit: string;
  hint: string;
}) {
  return (
    <ValueRow id={`arconte-${name}`} label={label} hint={hint} error={editor.errorAt(`/${name}`)}>
      {(aria) => (
        <span className="flex items-center gap-2 text-sm text-text-muted">
          <span className="w-24">
            <input
              {...aria}
              type="number"
              inputMode="numeric"
              step={1}
              value={editor.edits.numbers[name] ?? String(editor.settings[name])}
              disabled={editor.readOnly}
              onChange={(ev) => {
                const text = ev.target.value;
                editor.setEdits((e) => ({ ...e, numbers: { ...e.numbers, [name]: text } }));
              }}
              className={setupInput}
            />
          </span>
          <span className="w-20">{unit}</span>
        </span>
      )}
    </ValueRow>
  );
}

export function SelectSetting({
  editor,
  name,
  label,
  value,
  options,
  onChange,
}: {
  editor: Editor;
  name: 'defaultDays' | 'defaultExportFormat';
  label: string;
  value: string | number;
  options: { value: string | number; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <ValueRow id={`arconte-${name}`} label={label} error={editor.errorAt(`/${name}`)}>
      {(aria) => (
        <span className="w-full sm:w-72">
          <select
            {...aria}
            value={value}
            disabled={editor.readOnly}
            onChange={(ev) => onChange(ev.target.value)}
            className={setupInput}
          >
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </span>
      )}
    </ValueRow>
  );
}
