'use client';

import React from 'react';

export interface SetupSearchInputProps {
  value: string;
  onChange: (next: string) => void;
  /** Enter opens the first Quick Find hit when provided. */
  onSubmitSearch?: () => void;
  /** Live status: "3 resultados" / "Sin resultados" / "". */
  resultStatus?: string;
  placeholder?: string;
  className?: string;
}

/**
 * Búsqueda rápida for the Setup sidebar (Salesforce Quick Find, Spanish chrome).
 */
export function SetupSearchInput({
  value,
  onChange,
  onSubmitSearch,
  resultStatus = '',
  placeholder = 'Buscar…',
  className,
}: SetupSearchInputProps) {
  return (
    <div className={['relative', className ?? ''].join(' ')}>
      <label
        htmlFor="setup-quick-find"
        className="mb-2 flex items-baseline justify-between gap-2 text-[13px] font-semibold text-text-main"
      >
        <span>Búsqueda rápida</span>
        <kbd
          className="hidden font-body text-[11px] font-medium text-text-muted sm:inline"
          title="Atajo: /"
        >
          /
        </kbd>
      </label>
      <div className="relative">
        <span
          className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-text-muted"
          aria-hidden="true"
        >
          <svg
            className="h-3.5 w-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M21 21l-4.35-4.35M11 19a8 8 0 100-16 8 8 0 000 16z"
            />
          </svg>
        </span>
        <input
          id="setup-quick-find"
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            onSubmitSearch?.();
          }}
          placeholder={placeholder}
          aria-label="Búsqueda rápida en Configuración"
          aria-describedby={
            resultStatus ? 'setup-quick-find-status' : undefined
          }
          autoComplete="off"
          className="h-8 w-full rounded-sm border border-border-subtle bg-background pl-8 pr-8 text-[13px] text-text-main placeholder:text-text-muted transition-colors hover:border-border-strong focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30"
        />
        {value.length > 0 ? (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Limpiar búsqueda"
            className="absolute inset-y-0 right-1 my-auto flex h-6 w-6 items-center justify-center rounded-sm text-text-muted transition-colors hover:bg-surface-alt hover:text-text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
          >
            <svg
              className="h-3 w-3"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.5}
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M6 6l12 12M18 6L6 18"
              />
            </svg>
          </button>
        ) : null}
      </div>
      {resultStatus ? (
        <p
          id="setup-quick-find-status"
          className="mt-1.5 text-[11px] text-text-muted"
          role="status"
          aria-live="polite"
        >
          {resultStatus}
        </p>
      ) : (
        <span id="setup-quick-find-status" className="sr-only" role="status" aria-live="polite" />
      )}
    </div>
  );
}
