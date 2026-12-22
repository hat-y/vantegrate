'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { ImageIcon, RotateCcw, Trash2, Upload } from 'lucide-react';
import type { CompanyProfileDto } from '@vantegrate/api-types';
import StatusBadge from '@/core/components/ui/StatusBadge';
import {
  COMPANY_LOGO_ACCEPT,
  COMPANY_LOGO_ALLOWED_TYPES,
  COMPANY_LOGO_MAX_BYTES,
  companyLogoSrc,
  deleteCompanyLogo,
  uploadCompanyLogo,
} from '../../company/client';
import { DraftModal } from '../emailMailboxes/DraftModal';
import { setupBtn, useUnsavedChangesGuard } from '../ui';
import { LoginPreview } from './LoginPreview';
import { useSaveProfile } from './useSaveProfile';
import { WindowActions } from './WindowActions';

type PendingLogo = { kind: 'unchanged' } | { kind: 'upload'; file: File; previewUrl: string } | { kind: 'remove' };

/** The logo is chosen or removed here and sent only with «Guardar». */
export function LogoModal({ profile, onClose }: { profile: CompanyProfileDto; onClose: () => void }) {
  const formId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [logo, setLogo] = useState<PendingLogo>({ kind: 'unchanged' });
  const [fileError, setFileError] = useState<string | null>(null);
  const { pending, fieldErrors, save } = useSaveProfile(onClose);
  const dirty = logo.kind !== 'unchanged';
  useUnsavedChangesGuard(dirty);

  useEffect(() => {
    if (logo.kind !== 'upload') return;
    const url = logo.previewUrl;
    return () => URL.revokeObjectURL(url);
  }, [logo]);

  const src = logo.kind === 'upload' ? logo.previewUrl : logo.kind === 'remove' ? null : companyLogoSrc(profile);
  const error = fileError ?? fieldErrors.file;

  const pick = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.type && !COMPANY_LOGO_ALLOWED_TYPES.has(file.type)) {
      setFileError('El logo debe estar en formato PNG, JPG o WebP.');
      return;
    }
    if (file.size > COMPANY_LOGO_MAX_BYTES) {
      setFileError('El logo no puede superar los 2 MB.');
      return;
    }
    setFileError(null);
    setLogo({ kind: 'upload', file, previewUrl: URL.createObjectURL(file) });
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    if (logo.kind === 'unchanged') return onClose();
    setFileError(null);
    save(logo.kind === 'upload' ? () => uploadCompanyLogo(logo.file) : deleteCompanyLogo);
  };

  return (
    <DraftModal
      dirty={dirty}
      onClose={onClose}
      title="Logo de la empresa"
      description="Se muestra al iniciar sesión."
      footer={(close) => <WindowActions formId={formId} pending={pending} onCancel={close} />}
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-4 py-1">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex h-16 min-w-28 max-w-52 items-center justify-center rounded-lg border border-border-subtle bg-surface px-3">
            {src ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={src} alt={`Logo de ${profile.displayName}`} className="max-h-12 w-auto max-w-[180px] object-contain" />
            ) : (
              <span className="flex items-center gap-2 text-sm text-text-muted">
                <ImageIcon className="size-4" aria-hidden="true" />
                Sin logo
              </span>
            )}
          </div>
          {logo.kind === 'upload' ? <StatusBadge status="warning">Nuevo · sin guardar</StatusBadge> : null}
          {logo.kind === 'remove' ? <StatusBadge status="warning">Se quitará al guardar</StatusBadge> : null}
        </div>
        <div className="flex flex-wrap gap-2 max-sm:[&>button]:flex-1">
          <input
            ref={input}
            type="file"
            accept={COMPANY_LOGO_ACCEPT}
            className="sr-only"
            tabIndex={-1}
            aria-label="Seleccionar archivo de logo"
            onChange={pick}
          />
          <button type="button" disabled={pending} className={setupBtn} onClick={() => input.current?.click()}>
            <Upload className="size-4" aria-hidden="true" />
            {src ? 'Cambiar logo' : 'Subir logo'}
          </button>
          {src ? (
            <button
              type="button"
              disabled={pending}
              className={`${setupBtn} text-status-danger hover:bg-status-danger-soft`}
              onClick={() => {
                setFileError(null);
                setLogo(profile.hasLogo ? { kind: 'remove' } : { kind: 'unchanged' });
              }}
            >
              <Trash2 className="size-4" aria-hidden="true" />
              Quitar logo
            </button>
          ) : null}
          {dirty ? (
            <button
              type="button"
              disabled={pending}
              className={setupBtn}
              onClick={() => {
                setFileError(null);
                setLogo({ kind: 'unchanged' });
              }}
            >
              <RotateCcw className="size-4" aria-hidden="true" />
              Deshacer
            </button>
          ) : null}
        </div>
        <p className="text-sm text-text-muted">
          PNG, JPG o WebP · hasta 2 MB · mejor con fondo transparente. Puede ser cuadrado u horizontal.
        </p>
        {logo.kind === 'upload' ? (
          <p className="text-sm text-text-muted [overflow-wrap:anywhere]">Archivo elegido: {logo.file.name}</p>
        ) : logo.kind === 'unchanged' && profile.hasLogo && profile.logoWidth && profile.logoHeight ? (
          <p className="text-sm text-text-muted">
            Actual: {profile.logoWidth}×{profile.logoHeight} px
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm font-medium text-status-danger">
            {error}
          </p>
        ) : null}
        <LoginPreview name={profile.displayName} logoSrc={src} />
      </form>
    </DraftModal>
  );
}
