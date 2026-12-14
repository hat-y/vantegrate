'use client';

import React from 'react';
import { setupInput } from './ui/controls';

export interface SetupSearchInputProps {
  value: string;
  onChange: (next: string) => void;
  /** Enter opens the first Quick Find hit when provided. */
  onSubmitSearch?: () => void;
  /** Live status: «3 resultados» / «Sin resultados» / «». */
  resultStatus?: string;
  placeholder?: string;
  className?: string;
  /** DOM id of the input (the sidebar one is `setup-quick-find`, the «/» shortcut target). */
  id?: string;
  /** Visible label text; the home search hides it and keeps it for screen readers. */
  label?: string;
  hideLabel?: boolean;
  /** Shows the «/» shortcut hint next to the label. */
  showShortcut?: boolean;
}

/**
 * Búsqueda rápida of Setup: the same input in the sidebar (every Setup page) and on the home.
 * Matching lives in `quickFind.ts`; this only collects the text.
 */
export function SetupSearchInput({
  value,
  onChange,
  onSubmitSearch,
  resultStatus = '',
  placeholder = 'Buscar…',
  className,
  id = 'setup-quick-find',
  label = 'Búsqueda rápida',
  hideLabel = false,
  showShortcut = true,
}: SetupSearchInputProps) {
  const statusId = `${id}-status`;
  return (
    <div className={['relative', className ?? ''].join(' ')}>
      <label
        htmlFor={id}
        className={
          hideLabel
            ? 'sr-only'
            : 'mb-2 flex items-baseline justify-between gap-2 text-sm font-semibold text-text-main'
        }
      >
        <span>{label}</span>
        {showShortcut && !hideLabel ? (
          <kbd
            className="hidden font-body text-xs font-medium text-text-muted sm:inline"
            title="Atajo: /"
          >
            /
          </kbd>
        ) : null}
      </label>
      <div className="relative">
        <span
          className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-text-muted"
          aria-hidden="true"
        >
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M21 21l-4.35-4.35M11 19a8 8 0 100-16 8 8 0 000 16z"
            />
          </svg>
        </span>
        <input
          id={id}
          type="text"
          value={value}
          onChange={(ev) => onChange(ev.target.value)}
          onKeyDown={(ev) => {
            if (ev.key !== 'Enter') return;
            ev.preventDefault();
            onSubmitSearch?.();
          }}
          placeholder={placeholder}
          aria-label={label}
          aria-describedby={statusId}
          autoComplete="off"
          className={`${setupInput} pl-9 pr-10`}
        />
        {value.length > 0 ? (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Limpiar búsqueda"
            className="absolute inset-y-0 right-1 my-auto flex h-8 w-8 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-alt hover:text-text-main focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
          >
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.5}
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        ) : null}
      </div>
      <p
        id={statusId}
        className={resultStatus ? 'mt-1.5 text-xs text-text-muted' : 'sr-only'}
        role="status"
        aria-live="polite"
      >
        {resultStatus}
      </p>
    </div>
  );
}
