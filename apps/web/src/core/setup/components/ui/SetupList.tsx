'use client';

import React from 'react';
import { Search } from 'lucide-react';
import { setupInput } from './controls';

/**
 * The card of a Setup list: optional title, one filter bar, the table (a `DataTable`, edge to edge) and
 * the count. Every list of the Setup uses it, so search, filters and count are always in the same place.
 */
export function SetupList({
  id,
  label,
  title,
  hint,
  filters,
  bulk,
  count,
  children,
}: {
  id?: string;
  /** Name of the region when there is no visible title. */
  label?: string;
  title?: string;
  hint?: string;
  filters?: React.ReactNode;
  /** Bar of the actions over the selected rows. */
  bulk?: React.ReactNode;
  count?: string;
  children: React.ReactNode;
}) {
  const headingId = id ? `h-${id}` : undefined;
  return (
    <section
      id={id}
      aria-label={title ? undefined : label}
      aria-labelledby={title ? headingId : undefined}
      data-setup-box=""
      className="overflow-hidden rounded-xl border border-border-subtle bg-surface"
    >
      {title ? (
        <header className="px-4 pb-2 pt-5 sm:px-5">
          <h2 id={headingId} className="font-display text-base font-semibold text-primary">
            {title}
          </h2>
          {hint ? <p className="mt-1 max-w-[56ch] text-sm text-text-muted">{hint}</p> : null}
        </header>
      ) : null}
      {filters ? (
        <div role="search" className="flex flex-wrap items-end gap-3 px-4 py-3 sm:px-5">
          {filters}
        </div>
      ) : null}
      {bulk}
      <div
        className={`sm:[&_:is(td,th):first-child]:pl-5 sm:[&_:is(td,th):last-child]:pr-5 ${
          filters || title ? 'border-t border-border-subtle' : ''
        }`}
      >
        {children}
      </div>
      {count ? (
        <p role="status" className="border-t border-border-subtle px-4 py-3 text-sm text-text-muted sm:px-5">
          {count}
        </p>
      ) : null}
    </section>
  );
}

/** Search field of a list: takes the free width, full width on a phone. */
export function SetupSearch({
  id,
  label = 'Buscar',
  placeholder,
  value,
  disabled,
  onChange,
}: {
  id: string;
  label?: string;
  placeholder: string;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="relative min-w-56 flex-1 max-sm:basis-full">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-muted"
      />
      <input
        id={id}
        type="search"
        data-search="list"
        autoComplete="off"
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className={`${setupInput} pl-9`}
      />
    </div>
  );
}

/** One filter of a list: its name over the select on a phone, next to it from `sm` up. */
export function SetupFilter({
  id,
  label,
  value,
  options,
  disabled,
  className = '',
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  disabled?: boolean;
  className?: string;
  onChange: (value: string) => void;
}) {
  return (
    <div
      className={`flex min-w-0 flex-col gap-1 max-sm:min-w-32 max-sm:flex-1 sm:flex-row sm:items-center sm:gap-2 ${className}`}
    >
      <label htmlFor={id} className="shrink-0 text-sm text-text-muted">
        {label}
      </label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className={`${setupInput} sm:w-auto`}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Name of a row that opens it. */
export const setupRowLink =
  'block max-w-full truncate rounded text-left font-semibold text-text-main max-sm:-my-1 max-sm:py-3 sm:py-0.5 hover:text-primary hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';

/**
 * A row of a `DataTable` on a phone (`renderMobileCard`): name first, its details under it in muted
 * text, its state or action on the right.
 */
export function SetupRowCard({
  leading,
  title,
  lines,
  aside,
  dense = false,
}: {
  leading?: React.ReactNode;
  title: React.ReactNode;
  lines: ReadonlyArray<React.ReactNode>;
  aside?: React.ReactNode;
  /** The title is plain text: no need for a finger-sized line. */
  dense?: boolean;
}) {
  return (
    <div className="flex items-center gap-3">
      {leading ? <div className="grid size-11 shrink-0 place-items-center">{leading}</div> : null}
      <div className="min-w-0 flex-1 space-y-1 text-sm text-text-muted">
        <div className={`flex items-center font-semibold text-text-main ${dense ? '' : 'min-h-9'}`}>{title}</div>
        {lines.filter(Boolean).map((line, index) => (
          <div key={index} className="min-w-0 break-words">
            {line}
          </div>
        ))}
      </div>
      {aside ? <div className="shrink-0">{aside}</div> : null}
    </div>
  );
}
