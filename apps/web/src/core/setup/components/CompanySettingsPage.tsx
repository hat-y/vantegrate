'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ImageIcon, RotateCcw, Trash2, Upload } from 'lucide-react';
import type { CompanyProfileDto, UpdateCompanyProfileRequest } from '@vantegrate/api-types';
import { invalidateClientBrandCache } from '@/core/auth/clientBrand';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import {
  COMPANY_LOGO_ACCEPT,
  COMPANY_LOGO_ALLOWED_TYPES,
  COMPANY_LOGO_MAX_BYTES,
  COMPANY_PROFILE_QUERY_KEY,
  COMPANY_TIMEZONES,
  CompanyApiError,
  companyLogoSrc,
  deleteCompanyLogo,
  fetchCompanyProfile,
  updateCompanyProfile,
  uploadCompanyLogo,
} from '../company/client';
import {
  SaveBar,
  SetupField,
  SetupPageHeader,
  SetupSection,
  setupBtn,
  setupBtnPrimary,
  setupInput,
  useUnsavedChangesGuard,
} from './ui';

interface FormDraft {
  displayName: string;
  legalName: string;
  taxId: string;
  supportEmail: string;
  website: string;
  timezone: string;
}

type PendingLogo =
  | { kind: 'unchanged' }
  | { kind: 'upload'; file: File; previewUrl: string }
  | { kind: 'remove' };

function toDraft(profile: CompanyProfileDto): FormDraft {
  return {
    displayName: profile.displayName,
    legalName: profile.legalName ?? '',
    taxId: profile.taxId ?? '',
    supportEmail: profile.supportEmail ?? '',
    website: profile.website ?? '',
    timezone: profile.timezone,
  };
}

function toPayload(draft: FormDraft): UpdateCompanyProfileRequest {
  const opt = (value: string): string | undefined => {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  };
  return {
    displayName: draft.displayName.trim(),
    legalName: opt(draft.legalName),
    taxId: opt(draft.taxId),
    supportEmail: opt(draft.supportEmail),
    website: opt(draft.website),
    timezone: draft.timezone.trim(),
  };
}

function areFieldsDirty(draft: FormDraft | null, stored: CompanyProfileDto | undefined): boolean {
  if (!draft || !stored) return false;
  const base = toDraft(stored);
  return (
    draft.displayName !== base.displayName ||
    draft.legalName !== base.legalName ||
    draft.taxId !== base.taxId ||
    draft.supportEmail !== base.supportEmail ||
    draft.website !== base.website ||
    draft.timezone !== base.timezone
  );
}

/**
 * Setup → Empresa → Datos de la empresa.
 *
 * Lets `setup:manage` administrators configure the tenant's public display name,
 * brand logo (shown above the login heading), optional fiscal/contact details,
 * and default IANA timezone. Logo selections and removals stay staged in local
 * preview until the administrator confirms via «Guardar cambios».
 */
export function CompanySettingsPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Local edits over the stored profile; null = "as stored".
  const [draft, setDraft] = useState<FormDraft | null>(null);
  const [pendingLogo, setPendingLogo] = useState<PendingLogo>({ kind: 'unchanged' });
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [logoError, setLogoError] = useState<string | null>(null);

  // Revoke any object URL created for local logo previews when replaced or unmounted.
  useEffect(() => {
    if (pendingLogo.kind !== 'upload') return;
    const url = pendingLogo.previewUrl;
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [pendingLogo]);

  const query = useQuery({
    queryKey: COMPANY_PROFILE_QUERY_KEY,
    queryFn: fetchCompanyProfile,
    retry: false,
  });

  const save = useMutation({
    mutationFn: async (input: {
      profilePayload: UpdateCompanyProfileRequest | null;
      logo: PendingLogo;
    }) => {
      let latest: CompanyProfileDto | null = null;
      if (input.profilePayload) {
        latest = await updateCompanyProfile(input.profilePayload);
      }
      if (input.logo.kind === 'upload') {
        latest = await uploadCompanyLogo(input.logo.file);
      } else if (input.logo.kind === 'remove') {
        latest = await deleteCompanyLogo();
      }
      return latest;
    },
    onSuccess: (saved) => {
      if (saved) {
        queryClient.setQueryData(COMPANY_PROFILE_QUERY_KEY, saved);
      }
      invalidateClientBrandCache();
      setDraft(null);
      setPendingLogo({ kind: 'unchanged' });
      setFieldErrors({});
      setLogoError(null);
      toast({ title: 'Datos de la empresa actualizados.', type: 'success' });
    },
    onError: (err: unknown) => {
      if (err instanceof CompanyApiError && Object.keys(err.fieldErrors).length > 0) {
        if (err.fieldErrors.file) setLogoError(err.fieldErrors.file);
        setFieldErrors(err.fieldErrors);
      }
      toast({
        title: userMessage(err, 'No se pudieron guardar los cambios. Intentá de nuevo.'),
        type: 'error',
      });
    },
  });

  const stored = query.data;
  const form: FormDraft | null = draft ?? (stored ? toDraft(stored) : null);
  const fieldsDirty = areFieldsDirty(draft, stored);
  const logoDirty = pendingLogo.kind !== 'unchanged';
  const dirty = fieldsDirty || logoDirty;
  const guard = useUnsavedChangesGuard(dirty);
  const forbidden = query.error instanceof CompanyApiError && query.error.status === 403;

  const timezoneOptions = useMemo(() => {
    const current = form?.timezone;
    if (!current || COMPANY_TIMEZONES.some((tz) => tz.value === current)) {
      return COMPANY_TIMEZONES;
    }
    return [{ value: current, label: current }, ...COMPANY_TIMEZONES];
  }, [form?.timezone]);

  const updateField = <K extends keyof FormDraft>(key: K, value: FormDraft[K]) => {
    if (!stored) return;
    setDraft((prev) => ({ ...(prev ?? toDraft(stored)), [key]: value }));
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.type && !COMPANY_LOGO_ALLOWED_TYPES.has(file.type)) {
      setLogoError('El logo debe estar en formato PNG, JPG o WebP.');
      return;
    }
    if (file.size > COMPANY_LOGO_MAX_BYTES) {
      setLogoError('El logo no puede superar los 2 MB.');
      return;
    }
    setLogoError(null);
    const previewUrl = URL.createObjectURL(file);
    setPendingLogo({ kind: 'upload', file, previewUrl });
  };

  const handleStageRemoveLogo = () => {
    setLogoError(null);
    if (stored?.hasLogo) {
      setPendingLogo({ kind: 'remove' });
    } else {
      setPendingLogo({ kind: 'unchanged' });
    }
  };

  const handleDiscardAll = () => {
    setDraft(null);
    setPendingLogo({ kind: 'unchanged' });
    setFieldErrors({});
    setLogoError(null);
  };

  const handleSave = () => {
    if (!form || !dirty) return;
    const trimmedName = form.displayName.trim();
    if (!trimmedName) {
      setFieldErrors({ displayName: 'El nombre visible es obligatorio.' });
      return;
    }
    setFieldErrors({});
    setLogoError(null);
    save.mutate({
      profilePayload: fieldsDirty ? toPayload(form) : null,
      logo: pendingLogo,
    });
  };

  const storedLogoSrc = stored ? companyLogoSrc(stored) : null;
  const effectiveLogoSrc =
    pendingLogo.kind === 'upload'
      ? pendingLogo.previewUrl
      : pendingLogo.kind === 'remove'
        ? null
        : storedLogoSrc;
  const previewName = form?.displayName.trim() || stored?.displayName || '';

  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Empresa' },
          { label: 'Datos de la empresa' },
        ]}
        title="Datos de la empresa"
        description="Configurá el nombre visible, el logo que se muestra en el inicio de sesión y los datos generales de tu organización."
      />

      {query.isPending ? (
        <p className="text-sm text-text-muted">Cargando datos de la empresa…</p>
      ) : forbidden ? (
        <p
          role="alert"
          className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main"
        >
          No tenés permiso para editar los datos de la empresa. Pedile acceso de administración a
          quien gestione tu organización.
        </p>
      ) : query.isError || !stored || !form ? (
        <div
          role="alert"
          className="rounded-xl border border-status-danger/40 bg-status-danger/10 p-5 text-sm text-status-danger"
        >
          <p>{userMessage(query.error, 'No se pudieron cargar los datos de la empresa.')}</p>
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
            id="identidad-marca"
            title="Identidad y marca"
            hint="El nombre y el logo identifican a tu organización en el inicio de sesión. Probá cómo queda en la vista previa y confirmá con Guardar cambios."
          >
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
              <div className="space-y-5">
                <SetupField
                  id="company-display-name"
                  label="Nombre visible"
                  hint="Es el nombre que verán las personas de tu equipo al iniciar sesión."
                  error={fieldErrors.displayName}
                >
                  {(aria) => (
                    <input
                      {...aria}
                      type="text"
                      maxLength={80}
                      value={form.displayName}
                      disabled={save.isPending}
                      onChange={(e) => updateField('displayName', e.target.value)}
                      className={setupInput}
                      placeholder="Ej.: Mi Empresa"
                    />
                  )}
                </SetupField>

                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="block text-sm font-semibold text-text-main">
                      Logo de la empresa
                    </span>
                    {pendingLogo.kind === 'upload' ? (
                      <span className="rounded-full bg-status-warning-soft px-2 py-0.5 text-xs font-semibold text-status-warning">
                        Nuevo · sin guardar
                      </span>
                    ) : pendingLogo.kind === 'remove' ? (
                      <span className="rounded-full bg-status-warning-soft px-2 py-0.5 text-xs font-semibold text-status-warning">
                        Se quitará al guardar
                      </span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-4 rounded-xl border border-border-subtle bg-surface-alt/60 p-4">
                    <div className="flex h-16 min-w-28 max-w-52 items-center justify-center rounded-lg border border-border-subtle bg-surface px-3">
                      {effectiveLogoSrc ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={effectiveLogoSrc}
                          alt={`Logo de ${previewName}`}
                          className="max-h-12 max-w-[180px] w-auto object-contain"
                        />
                      ) : (
                        <div className="flex items-center gap-2 text-xs font-medium text-text-muted">
                          <ImageIcon className="size-4" aria-hidden="true" />
                          <span>Sin logo</span>
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept={COMPANY_LOGO_ACCEPT}
                          className="sr-only"
                          aria-label="Seleccionar archivo de logo"
                          onChange={handleFileChange}
                        />
                        <button
                          type="button"
                          disabled={save.isPending}
                          className={setupBtn}
                          onClick={() => fileInputRef.current?.click()}
                        >
                          <Upload className="size-4" aria-hidden="true" />
                          {effectiveLogoSrc ? 'Cambiar logo' : 'Subir logo'}
                        </button>
                        {effectiveLogoSrc ? (
                          <button
                            type="button"
                            disabled={save.isPending}
                            className={`${setupBtn} text-status-danger hover:bg-status-danger/10`}
                            onClick={handleStageRemoveLogo}
                          >
                            <Trash2 className="size-4" aria-hidden="true" />
                            Quitar logo
                          </button>
                        ) : null}
                        {logoDirty ? (
                          <button
                            type="button"
                            disabled={save.isPending}
                            className={setupBtn}
                            onClick={() => {
                              setPendingLogo({ kind: 'unchanged' });
                              setLogoError(null);
                            }}
                          >
                            <RotateCcw className="size-4" aria-hidden="true" />
                            Deshacer
                          </button>
                        ) : null}
                      </div>
                      <p className="text-xs text-text-muted">
                        PNG, JPG o WebP · hasta 2 MB · fondo transparente recomendado. Se adapta a
                        logos cuadrados y horizontales.
                      </p>
                      {pendingLogo.kind === 'upload' ? (
                        <p className="text-xs text-text-muted">
                          Archivo seleccionado: {pendingLogo.file.name} (se aplicará al guardar)
                        </p>
                      ) : pendingLogo.kind === 'unchanged' &&
                        stored.hasLogo &&
                        stored.logoWidth &&
                        stored.logoHeight ? (
                        <p className="text-xs text-text-muted">
                          Actual: {stored.logoWidth}×{stored.logoHeight} px
                        </p>
                      ) : null}
                    </div>
                  </div>
                  {logoError ? (
                    <p role="alert" className="text-sm font-medium text-status-danger">
                      {logoError}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="rounded-xl border border-border-subtle bg-surface-alt/50 p-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                  Vista previa en inicio de sesión
                </p>
                <div className="mt-3 rounded-lg border border-border-subtle bg-surface p-5 shadow-xs">
                  {effectiveLogoSrc ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={effectiveLogoSrc}
                      alt=""
                      aria-hidden="true"
                      className="mb-3 max-h-10 max-w-[180px] w-auto object-contain"
                    />
                  ) : null}
                  <p className="text-base font-bold leading-snug text-text-main">
                    Iniciá sesión en {previewName || 'tu organización'}
                  </p>
                  <p className="mt-1 text-xs text-text-muted">
                    Ingresá con el correo de tu cuenta.
                  </p>
                  <div className="mt-4 space-y-2" aria-hidden="true">
                    <div className="h-7 rounded-md border border-border-subtle bg-surface-alt" />
                    <div className="h-7 rounded-md border border-border-subtle bg-surface-alt" />
                    <div className="h-7 rounded-md bg-primary/90" />
                  </div>
                </div>
              </div>
            </div>
          </SetupSection>

          <SetupSection
            id="datos-contacto"
            title="Datos fiscales y contacto"
            hint="Información opcional de la organización para referencia administrativa y soporte."
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <SetupField
                id="company-legal-name"
                label="Razón social (opcional)"
                error={fieldErrors.legalName}
              >
                {(aria) => (
                  <input
                    {...aria}
                    type="text"
                    maxLength={120}
                    value={form.legalName}
                    disabled={save.isPending}
                    onChange={(e) => updateField('legalName', e.target.value)}
                    className={setupInput}
                    placeholder="Ej.: Mi Empresa S.A."
                  />
                )}
              </SetupField>

              <SetupField
                id="company-tax-id"
                label="Identificación fiscal / CUIT (opcional)"
                error={fieldErrors.taxId}
              >
                {(aria) => (
                  <input
                    {...aria}
                    type="text"
                    maxLength={40}
                    value={form.taxId}
                    disabled={save.isPending}
                    onChange={(e) => updateField('taxId', e.target.value)}
                    className={setupInput}
                    placeholder="Ej.: 30-71234567-8"
                  />
                )}
              </SetupField>

              <SetupField
                id="company-support-email"
                label="Correo de soporte (opcional)"
                error={fieldErrors.supportEmail}
              >
                {(aria) => (
                  <input
                    {...aria}
                    type="email"
                    maxLength={254}
                    value={form.supportEmail}
                    disabled={save.isPending}
                    onChange={(e) => updateField('supportEmail', e.target.value)}
                    className={setupInput}
                    placeholder="soporte@tuempresa.com"
                  />
                )}
              </SetupField>

              <SetupField
                id="company-website"
                label="Sitio web (opcional)"
                error={fieldErrors.website}
              >
                {(aria) => (
                  <input
                    {...aria}
                    type="url"
                    maxLength={255}
                    value={form.website}
                    disabled={save.isPending}
                    onChange={(e) => updateField('website', e.target.value)}
                    className={setupInput}
                    placeholder="https://tuempresa.com"
                  />
                )}
              </SetupField>
            </div>
          </SetupSection>

          <SetupSection
            id="region-horarios"
            title="Región y horarios"
            hint="Zona horaria de referencia de tu organización."
          >
            <div className="max-w-md">
              <SetupField
                id="company-timezone"
                label="Zona horaria"
                error={fieldErrors.timezone}
              >
                {(aria) => (
                  <select
                    {...aria}
                    value={form.timezone}
                    disabled={save.isPending}
                    onChange={(e) => updateField('timezone', e.target.value)}
                    className={setupInput}
                  >
                    {timezoneOptions.map((tz) => (
                      <option key={tz.value} value={tz.value}>
                        {tz.label}
                      </option>
                    ))}
                  </select>
                )}
              </SetupField>
            </div>
          </SetupSection>

          <SaveBar
            dirty={dirty}
            saving={save.isPending}
            onDiscard={handleDiscardAll}
            onSave={handleSave}
          />
        </>
      )}

      <ConfirmDialog
        open={guard.pendingHref !== null}
        onClose={guard.stay}
        onCancel={guard.stay}
        onConfirm={guard.leave}
        title="¿Salir sin guardar?"
        description="Modificaste los datos de la empresa y todavía no los guardaste."
        message="Si salís ahora, se pierden los cambios pendientes."
        confirmLabel="Salir sin guardar"
        cancelLabel="Seguir editando"
        destructive
      />
    </div>
  );
}
