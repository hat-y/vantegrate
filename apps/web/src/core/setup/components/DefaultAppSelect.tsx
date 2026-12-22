'use client';

import React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AdminNavigationDto } from '@vantegrate/api-types';
import { companyNavigationQuery } from '../queryKeys';
import { setupInput } from './ui';

export const DEFAULT_APP_HELP =
  'Al entrar, cada persona va a la última aplicación que usó; la primera vez, a la aplicación inicial de su grupo (si está en varios, el primero por orden alfabético).';

/** Apps of the tenant (admin navigation) for the "Aplicación inicial" picker and its label. */
export function useTenantApps() {
  return useQuery({ ...companyNavigationQuery, select: (data: AdminNavigationDto) => data.apps ?? [] });
}

export interface DefaultAppSelectProps {
  id: string;
  /** Slug of the chosen app, `null` for "Ninguna". */
  value: string | null;
  onChange: (slug: string | null) => void;
  disabled?: boolean;
  /** Backend detail reported for `/defaultAppSlug`, shown under the field. */
  error?: string | null;
  /** `row`: what it does on the left and the list on the right, to fill a whole box. */
  layout?: 'row';
}

export function DefaultAppSelect({ id, value, onChange, disabled, error, layout }: DefaultAppSelectProps) {
  const apps = useTenantApps();
  const list = apps.data ?? [];
  // A saved slug the list does not (or not yet) contain stays selectable so it is never lost.
  const known = value === null || list.some((a) => a.slug === value);
  const row = layout === 'row';
  const name = (
    <label htmlFor={id} className="mb-1 block text-sm font-semibold text-text-main">
      Aplicación inicial
    </label>
  );
  const help = (
    <p id={`${id}-help`} className="mt-1 max-w-[56ch] text-sm text-text-muted">
      {DEFAULT_APP_HELP}
    </p>
  );
  return (
    <div className={row ? 'grid gap-x-8 gap-y-2 md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)] md:items-start' : undefined}>
      {row ? (
        <div>
          {name}
          {help}
        </div>
      ) : (
        name
      )}
      <div>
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
        {row ? null : help}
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
    </div>
  );
}
