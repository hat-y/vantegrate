'use client';

import React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AdminNavigationDto } from '@vantegrate/api-types';
import { setupInput } from './ui';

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
      <label htmlFor={id} className="mb-1 block text-sm font-semibold text-text-main">
        Aplicación inicial
      </label>
      <select
        id={id}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
        className={setupInput}
      >
        <option value="">Ninguna</option>
        {!known && value ? <option value={value}>{value}</option> : null}
        {list.map((a) => (
          <option key={a.slug} value={a.slug}>
            {a.label}
          </option>
        ))}
      </select>
      <p id={`${id}-help`} className="mt-1 text-sm text-text-muted">
        {DEFAULT_APP_HELP}
      </p>
      {apps.isError ? (
        <p role="alert" className="mt-1 text-sm font-medium text-status-danger">
          <span>No se pudieron cargar las aplicaciones.</span>{' '}
          <button type="button" className="underline underline-offset-4" onClick={() => void apps.refetch()}>
            Reintentar
          </button>
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="mt-1 text-sm font-medium text-status-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
