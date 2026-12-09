'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useToast } from '@/core/components/ui/Toast';
import {
  CURRENCY_LABELS,
  CURRENCY_QUERY_KEY,
  CurrencyApiError,
  TENANT_CURRENCIES,
  fetchDefaultCurrency,
  updateDefaultCurrency,
  type TenantCurrency,
} from '../currency/client';
import { SetupBreadcrumbs } from './SetupBreadcrumbs';

const btnPrimary =
  'rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:opacity-90 disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted disabled:opacity-100 disabled:shadow-none transition-colors';

function isTenantCurrency(value: string): value is TenantCurrency {
  return (TENANT_CURRENCIES as readonly string[]).includes(value);
}

/**
 * Setup → Administración → Moneda.
 *
 * One job: the tenant default currency (ARS or USD). New products take it when
 * created without a currency; existing products and prices are untouched and
 * nothing is converted. Needs `setup:manage`: the backend answers 403 otherwise
 * and the form is replaced by a notice.
 */
export function CurrencySettingsPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // The choice the user made but has not saved; null = "as stored".
  const [picked, setPicked] = useState<TenantCurrency | null>(null);

  const query = useQuery({
    queryKey: CURRENCY_QUERY_KEY,
    queryFn: fetchDefaultCurrency,
    retry: false,
  });

  const save = useMutation({
    mutationFn: updateDefaultCurrency,
    onSuccess: (saved) => {
      queryClient.setQueryData(CURRENCY_QUERY_KEY, saved);
      setPicked(null);
      toast({ title: 'Moneda por defecto actualizada.', type: 'success' });
    },
    onError: (err: unknown) => {
      toast({
        title:
          err instanceof Error ? err.message : 'No se pudo guardar la moneda.',
        type: 'error',
      });
    },
  });

  const stored = query.data?.currency ?? null;
  const selected: string | null = picked ?? stored;
  const dirty = picked !== null && picked !== stored;
  const forbidden =
    query.error instanceof CurrencyApiError && query.error.status === 403;

  return (
    <div className="space-y-6">
      <header>
        <SetupBreadcrumbs
          crumbs={[
            { label: 'Configuración', href: '/setup' },
            { label: 'Administración', href: '/setup/administracion' },
            { label: 'Moneda' },
          ]}
        />
        <h1 className="font-display text-2xl font-bold text-text-main">
          Moneda
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-text-muted">
          Moneda por defecto de la organización. Los productos nuevos la usan
          cuando se crean sin moneda; los productos existentes y sus precios no
          cambian y no se convierte ningún importe.
        </p>
      </header>

      {query.isPending ? (
        <p className="text-sm text-text-muted">Cargando moneda…</p>
      ) : forbidden ? (
        <p
          role="alert"
          className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main"
        >
          No tenés permiso para cambiar la moneda. Pedile acceso de
          administración a quien gestione tu organización.
        </p>
      ) : query.isError ? (
        <div
          role="alert"
          className="rounded-xl border border-status-danger/40 bg-status-danger/10 p-5 text-sm text-status-danger"
        >
          <p>{query.error.message || 'No se pudo cargar la moneda.'}</p>
          <button
            type="button"
            className={`${btnPrimary} mt-3`}
            onClick={() => void query.refetch()}
          >
            Reintentar
          </button>
        </div>
      ) : (
        <form
          className="max-w-md space-y-4 rounded-xl border border-border-subtle bg-surface p-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (picked && dirty) save.mutate(picked);
          }}
        >
          <fieldset className="space-y-2" disabled={save.isPending}>
            <legend className="text-sm font-semibold text-text-main">
              Moneda por defecto
            </legend>
            {TENANT_CURRENCIES.map((code) => (
              <label
                key={code}
                className="flex items-center gap-2 text-sm text-text-main"
              >
                <input
                  type="radio"
                  name="default-currency"
                  value={code}
                  checked={selected === code}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (isTenantCurrency(value)) setPicked(value);
                  }}
                />
                {CURRENCY_LABELS[code]}
              </label>
            ))}
          </fieldset>
          <button
            type="submit"
            className={btnPrimary}
            disabled={!dirty || save.isPending}
          >
            {save.isPending ? 'Guardando…' : 'Guardar'}
          </button>
        </form>
      )}
    </div>
  );
}
