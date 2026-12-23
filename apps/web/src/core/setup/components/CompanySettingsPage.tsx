'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { userMessage } from '@/core/lib/errors/userError';
import { CURRENCY_LABELS, TENANT_CURRENCIES } from '../currency/client';
import { COMPANY_PROFILE_QUERY_KEY, CompanyApiError, companyLogoSrc, fetchCompanyProfile } from '../company/client';
import { FieldModal } from './company/FieldModal';
import { LoginPreview } from './company/LoginPreview';
import { LogoModal } from './company/LogoModal';
import { CONTACT_FIELDS, NAME_FIELD, TIMEZONE_FIELD, timezoneName, type FieldSpec } from './company/profile';
import { useCurrencyChoice } from './company/useCurrencyChoice';
import { SaveBar, SetupPageHeader, SetupRadio, useUnsavedChangesGuard, SetupGroup, SetupValueRow } from './ui';
import { LoadFailure } from './ui/LoadFailure';

/**
 * Setup → Empresa → Datos de la empresa: how the organization presents itself, its contact data, its
 * currency and its time zone. The profile and the currency are read and saved apart, each under its
 * own permission: a part that answers 403 is not shown.
 */
export function CompanySettingsPage() {
  const [open, setOpen] = useState<FieldSpec | 'logo' | null>(null);
  const company = useQuery({ queryKey: COMPANY_PROFILE_QUERY_KEY, queryFn: fetchCompanyProfile, retry: false });
  const currency = useCurrencyChoice();
  const guard = useUnsavedChangesGuard(currency.dirty);

  const profile = company.data;
  const forbidden = company.error instanceof CompanyApiError && company.error.status === 403;
  const loading = company.isPending || currency.query.isPending;
  const showCurrency = !currency.forbidden;
  const close = () => setOpen(null);

  const region = (
    <SetupGroup
      id="region"
      title={showCurrency ? (profile ? 'Moneda y región' : 'Moneda') : 'Región'}
      hint={
        showCurrency
          ? 'Para productos nuevos; los que ya existen no cambian. Podés vender en pesos y en dólares: cada pedido va en una sola moneda y los totales se muestran separados.'
          : 'La zona horaria de referencia de tu organización.'
      }
    >
      {!showCurrency ? null : currency.query.isError ? (
        <div className="py-3">
          <LoadFailure
            message={userMessage(currency.query.error, 'No se pudo cargar la moneda.')}
            onRetry={() => void currency.query.refetch()}
          />
        </div>
      ) : (
        <fieldset className="py-3" disabled={currency.saving}>
          <legend className="sr-only">Moneda por defecto</legend>
          {/* Keeps the first radio a first child, so it draws no divider over itself. */}
          <div>
            {TENANT_CURRENCIES.map((code) => (
              <SetupRadio
                key={code}
                name="default-currency"
                value={code}
                checked={currency.selected === code}
                onChange={() => currency.pick(code)}
                label={CURRENCY_LABELS[code]}
              />
            ))}
          </div>
        </fieldset>
      )}
      {profile ? (
        <SetupValueRow label={TIMEZONE_FIELD.row} onClick={() => setOpen(TIMEZONE_FIELD)}>
          {timezoneName(profile.timezone)}
        </SetupValueRow>
      ) : null}
    </SetupGroup>
  );

  return (
    <div className="space-y-5">
      <SetupPageHeader
        crumbs={[{ label: 'Configuración', href: '/setup' }, { label: 'Empresa' }, { label: 'Datos de la empresa' }]}
        title="Datos de la empresa"
        description="Cómo se presenta tu organización."
      />

      {loading ? (
        <div aria-busy="true" data-setup-box="" className="min-h-96 rounded-xl border border-border-subtle bg-surface p-4 sm:p-5">
          <p className="text-sm text-text-muted">Cargando datos de la empresa…</p>
        </div>
      ) : (
        <>
          {forbidden ? (
            <p role="alert" data-setup-box="" className="rounded-xl border border-border-subtle bg-surface p-4 text-sm text-text-main sm:p-5">
              No tenés permiso para editar los datos de la empresa. Pedile acceso de administración a
              quien gestione tu organización.
            </p>
          ) : !profile ? (
            <LoadFailure
              message={userMessage(company.error, 'No se pudieron cargar los datos de la empresa.')}
              onRetry={() => void company.refetch()}
            />
          ) : null}
          {profile ? (
            // Two columns of the same weight: what is filled in, and what shows or goes with it.
            <div className="grid gap-5 @[960px]/workspace:grid-cols-2 @[960px]/workspace:items-start">
              <div className="min-w-0 space-y-5">
              <SetupGroup id="identity" title="Identidad" hint="Lo que ve tu equipo al entrar.">
                <SetupValueRow label={NAME_FIELD.row} onClick={() => setOpen(NAME_FIELD)}>
                  {profile.displayName}
                </SetupValueRow>
                <SetupValueRow label="Logo" onClick={() => setOpen('logo')}>
                  {profile.hasLogo ? 'Cambiar' : 'Agregar'}
                </SetupValueRow>
              </SetupGroup>
              <SetupGroup id="contact" title="Datos fiscales y contacto" hint="Son opcionales.">
                {CONTACT_FIELDS.map((field) => (
                  <SetupValueRow key={field.id} label={field.row} onClick={() => setOpen(field)}>
                    {profile[field.id] || 'Agregar'}
                  </SetupValueRow>
                ))}
              </SetupGroup>
              </div>
              <div className="min-w-0 space-y-5">
                <section
                  aria-labelledby="h-company-login"
                  data-setup-box=""
                  className="space-y-4 rounded-xl border border-border-subtle bg-surface p-4 sm:p-5"
                >
                  <h2 id="h-company-login" className="font-display text-base font-semibold text-primary">
                    Así ven el inicio de sesión
                  </h2>
                  <LoginPreview name={profile.displayName} logoSrc={companyLogoSrc(profile)} />
                  <p className="text-sm text-text-muted">Cambia solo cuando cambiás el nombre o el logo.</p>
                </section>
                {region}
              </div>
            </div>
          ) : showCurrency ? (
            region
          ) : null}
          <SaveBar dirty={currency.dirty} saving={currency.saving} onDiscard={currency.discard} onSave={currency.save} />
        </>
      )}

      {profile && open === 'logo' ? <LogoModal profile={profile} onClose={close} /> : null}
      {profile && open && open !== 'logo' ? <FieldModal field={open} profile={profile} onClose={close} /> : null}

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
