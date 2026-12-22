'use client';

import { userMessage } from '@/core/lib/errors/userError';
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
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { SaveBar, SetupPageHeader, SetupSection, setupBtnPrimary, useUnsavedChangesGuard } from './ui';

function isTenantCurrency(value: string): value is TenantCurrency {
  return (TENANT_CURRENCIES as readonly string[]).includes(value);
}

/**
 * Setup → Empresa → Moneda.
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
    onError: (err: unknown, currency) => {
      toast({
        title: userMessage(err, 'No se pudo guardar la moneda. Intentá de nuevo.'),
        type: 'error',
        action: { label: 'Reintentar', onClick: () => save.mutate(currency) },
      });
    },
  });

  const stored = query.data?.currency ?? null;
  const selected: string | null = picked ?? stored;
  const dirty = picked !== null && picked !== stored;
  const guard = useUnsavedChangesGuard(dirty);
  const forbidden =
    query.error instanceof CurrencyApiError && query.error.status === 403;

  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Empresa' },
          { label: 'Moneda' },
        ]}
        title="Moneda"
        description="Los productos nuevos usan esta moneda cuando se crean sin elegir una. Los productos y precios que ya existen no cambian y no se convierte ningún importe."
      />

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
          <p>{userMessage(query.error, 'No se pudo cargar la moneda.')}</p>
          <button
            type="button"
            className={`${setupBtnPrimary} mt-3`}
            onClick={() => void query.refetch()}
          >
            Reintentar
          </button>
        </div>
      ) : (
        <>
          <SetupSection
            id="moneda-defecto"
            title="Moneda por defecto"
            hint="Elegí entre pesos argentinos (ARS) o dólares estadounidenses (USD)."
          >
            <fieldset className="space-y-2" disabled={save.isPending}>
              <legend className="sr-only">Moneda por defecto</legend>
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
          </SetupSection>
          <SaveBar
            dirty={dirty}
            saving={save.isPending}
            onDiscard={() => setPicked(null)}
            onSave={() => {
              if (picked && dirty) save.mutate(picked);
            }}
          />
        </>
      )}

      <ConfirmDialog
        open={guard.pendingHref !== null}
        onClose={guard.stay}
        onCancel={guard.stay}
        onConfirm={guard.leave}
        title="¿Salir sin guardar?"
        description="Cambiaste la moneda y todavía no la guardaste."
        message="Si salís ahora, se pierde el cambio de moneda."
        confirmLabel="Salir sin guardar"
        cancelLabel="Seguir editando"
        destructive
      />
    </div>
  );
}
