'use client';

import React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AdminNavigationDto } from '@vantegrate/api-types';

export const DEFAULT_APP_HELP =
  'Al entrar, cada persona va a la última aplicación que usó; la primera vez, a la aplicación inicial de su grupo (si está en varios, el primero por orden alfabético).';

async function fetchApps(): Promise<AdminNavigationDto['apps']> {
  const res = await fetch('/api/setup/navigation', { cache: 'no-store' });
  if (!res.ok) throw new Error(`Error ${res.status}`);
  return ((await res.json()) as AdminNavigationDto).apps ?? [];
}

/** Apps of the tenant (admin navigation) for the "Aplicación inicial" picker and its label. */
export function useTenantApps() {
  return useQuery({
    queryKey: ['setup', 'navigation-apps'],
    queryFn: fetchApps,
    retry: false,
  });
}

const fieldClass =
  'w-full rounded-lg border border-border-subtle bg-surface px-3.5 py-2.5 text-sm text-text-main transition-[border-color,box-shadow] focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25 disabled:opacity-60';

export interface DefaultAppSelectProps {
  id: string;
  /** Slug of the chosen app, `null` for "Ninguna". */
  value: string | null;
  onChange: (slug: string | null) => void;
  disabled?: boolean;
  /** Backend detail reported for `/defaultAppSlug`, shown under the field. */
  error?: string | null;
}

export function DefaultAppSelect({ id, value, onChange, disabled, error }: DefaultAppSelectProps) {
  const apps = useTenantApps();
  const list = apps.data ?? [];
  // A saved slug the list does not (or not yet) contain stays selectable so it is never lost.
  const known = value === null || list.some((a) => a.slug === value);
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-xs font-semibold text-text-main">
        Aplicación inicial
      </label>
      <select
        id={id}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
        className={fieldClass}
      >
        <option value="">Ninguna</option>
        {!known && value ? <option value={value}>{value}</option> : null}
        {list.map((a) => (
          <option key={a.slug} value={a.slug}>
            {a.label}
          </option>
        ))}
      </select>
      <p id={`${id}-help`} className="mt-1.5 text-[11px] leading-relaxed text-text-muted">
        {DEFAULT_APP_HELP}
      </p>
      {error ? (
        <p id={`${id}-error`} role="alert" className="mt-1 text-[12px] font-semibold text-status-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
