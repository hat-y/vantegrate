'use client';

import React, { useId, useState } from 'react';
import type { ExternalCredentialDto, ExternalCredentialRequest } from '@vantegrate/api-types';
import { DraftModal } from '../ui/DraftModal';
import {
  credentialErrorMessage,
  saveExternalCredential,
  type ExternalCredentialAuthType,
} from '../../externalCredentials/client';
import { setupBtn, setupBtnPrimary, SetupField, setupInput } from '../ui';
import { OPENROUTER_KEY } from './shared';

const IDENTIFIER_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const HEADER_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

function slugifyIdentifier(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

export function CredentialModal({
  editing,
  taken,
  defaultToCustom,
  onClose,
  onSaved,
}: {
  editing: ExternalCredentialDto | null;
  /** Internal names in use: saving one of them again would replace its key. */
  taken: string[];
  defaultToCustom: boolean;
  onClose: () => void;
  onSaved: (saved: ExternalCredentialDto) => void;
}) {
  const formId = useId();
  const isEditing = editing !== null;
  const initialService: 'openrouter' | 'custom' = isEditing
    ? editing.provider === OPENROUTER_KEY
      ? 'openrouter'
      : 'custom'
    : defaultToCustom
      ? 'custom'
      : 'openrouter';

  const [service, setService] = useState<'openrouter' | 'custom'>(initialService);
  const [label, setLabel] = useState(
    isEditing ? editing.label : initialService === 'openrouter' ? 'OpenRouter' : '',
  );
  const [identifier, setIdentifier] = useState(
    isEditing ? editing.provider : initialService === 'openrouter' ? OPENROUTER_KEY : '',
  );
  const [identifierEdited, setIdentifierEdited] = useState(isEditing);
  const [identifierOpen, setIdentifierOpen] = useState(false);
  const [authType, setAuthType] = useState<ExternalCredentialAuthType>(
    isEditing && (editing.authType === 'header' || editing.authType === 'basic')
      ? editing.authType
      : 'bearer',
  );
  const [headerName, setHeaderName] = useState(isEditing ? (editing.headerName ?? 'X-API-Key') : 'X-API-Key');
  const [username, setUsername] = useState(isEditing ? (editing.username ?? '') : '');
  const [baseUrl, setBaseUrl] = useState(isEditing ? (editing.baseUrl ?? '') : '');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const isOpenRouter = service === 'openrouter';
  const typed = [service, label, identifier, authType, headerName, username, baseUrl, secret];
  const [initial] = useState(() => JSON.stringify(typed));
  const dirty = JSON.stringify(typed) !== initial;

  const handleServiceChange = (next: 'openrouter' | 'custom') => {
    setService(next);
    setError(null);
    if (next === 'openrouter') {
      setLabel('OpenRouter');
      setIdentifier(OPENROUTER_KEY);
      setIdentifierEdited(false);
    } else {
      if (label === 'OpenRouter') setLabel('');
      if (identifier === OPENROUTER_KEY) setIdentifier('');
      setIdentifierEdited(false);
    }
  };

  const handleNameChange = (value: string) => {
    setLabel(value);
    setError(null);
    if (!isEditing && !isOpenRouter && !identifierEdited) {
      setIdentifier(slugifyIdentifier(value));
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;

    // The name goes first: the internal name is derived from it and sits folded away.
    const cleanLabel = label.trim();
    if (!isOpenRouter && !cleanLabel) {
      setError('Ingresá un nombre para reconocer la credencial.');
      return;
    }

    const cleanProvider = isOpenRouter ? OPENROUTER_KEY : identifier.trim();
    if (!IDENTIFIER_PATTERN.test(cleanProvider)) {
      setIdentifierOpen(true);
      setError('El nombre interno solo admite minúsculas, números, guiones bajos o medios.');
      return;
    }

    if (!isEditing && taken.includes(cleanProvider)) {
      if (!isOpenRouter) setIdentifierOpen(true);
      setError(
        isOpenRouter
          ? 'Ya hay una clave de OpenRouter. Para cambiarla, editá esa credencial.'
          : 'Ya hay una credencial con ese nombre interno. Elegí otro, o editá la que existe.',
      );
      return;
    }

    const cleanSecret = secret.trim();
    if (!cleanSecret) {
      setError('Pegá la clave para guardarla.');
      return;
    }

    const cleanHeader = headerName.trim();
    if (!isOpenRouter && authType === 'header' && !HEADER_PATTERN.test(cleanHeader)) {
      setError('Ingresá un nombre de encabezado válido (por ejemplo X-API-Key).');
      return;
    }

    const cleanUsername = username.trim();
    if (!isOpenRouter && authType === 'basic' && !cleanUsername) {
      setError('Ingresá el usuario.');
      return;
    }

    const cleanBaseUrl = baseUrl.trim();
    if (
      !isOpenRouter &&
      cleanBaseUrl &&
      !cleanBaseUrl.startsWith('https://') &&
      !cleanBaseUrl.startsWith('http://')
    ) {
      setError('La dirección debe empezar con https:// o http://.');
      return;
    }

    setError(null);
    setPending(true);
    try {
      const payload: ExternalCredentialRequest = isOpenRouter
        ? {
            secret: cleanSecret,
            ...(cleanLabel ? { label: cleanLabel } : {}),
          }
        : {
            secret: cleanSecret,
            label: cleanLabel,
            authType,
            ...(authType === 'header' ? { headerName: cleanHeader } : {}),
            ...(authType === 'basic' ? { username: cleanUsername } : {}),
            ...(cleanBaseUrl ? { baseUrl: cleanBaseUrl } : {}),
          };
      const saved = await saveExternalCredential(cleanProvider, payload);
      setSecret('');
      onSaved(saved);
    } catch (err) {
      setError(credentialErrorMessage(err));
      setPending(false);
    }
  };

  const secretLabel = isOpenRouter ? 'Clave de OpenRouter' : authType === 'basic' ? 'Contraseña' : 'Clave secreta';

  const footer = () => (
    <>
      <button type="button" className={`${setupBtn} max-sm:flex-1`} onClick={onClose} disabled={pending}>
        Cancelar
      </button>
      <button
        type="submit"
        form={formId}
        className={`${setupBtnPrimary} max-sm:flex-1`}
        disabled={pending}
        aria-busy={pending}
      >
        {pending
          ? isOpenRouter
            ? 'Validando…'
            : 'Guardando…'
          : isOpenRouter
            ? 'Validar y guardar'
            : 'Guardar credencial'}
      </button>
    </>
  );

  return (
    <DraftModal
      dirty={dirty && !pending}
      onClose={pending ? () => {} : onClose}
      title={isEditing ? `Editar «${editing.label}»` : 'Nueva credencial'}
      description={
        isEditing
          ? 'Para guardar cualquier cambio hay que escribir la clave otra vez.'
          : 'Se guarda cifrada y nadie puede volver a verla.'
      }
      footer={footer}
    >
      <form id={formId} onSubmit={submit} className="space-y-4 py-1" noValidate>
        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-status-danger/25 bg-status-danger-soft p-3 text-sm font-semibold text-status-danger"
          >
            {error}
          </div>
        ) : null}

        {!isEditing ? (
          <SetupField id={`${formId}-service`} label="Servicio">
            {(aria) => (
              <select
                {...aria}
                value={service}
                disabled={pending}
                onChange={(e) => handleServiceChange(e.target.value as 'openrouter' | 'custom')}
                className={setupInput}
              >
                <option value="openrouter">OpenRouter (modelos de IA)</option>
                <option value="custom">Otro servicio</option>
              </select>
            )}
          </SetupField>
        ) : null}

        <SetupField id={`${formId}-label`} label="Nombre">
          {(aria) => (
            <input
              {...aria}
              type="text"
              autoComplete="off"
              maxLength={80}
              value={label}
              disabled={pending}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder={isOpenRouter ? 'OpenRouter' : 'Sistema de gestión'}
              className={setupInput}
            />
          )}
        </SetupField>

        {!isOpenRouter ? (
          <>
            <SetupField id={`${formId}-auth`} label="Cómo se conecta">
              {(aria) => (
                <select
                  {...aria}
                  value={authType}
                  disabled={pending}
                  onChange={(e) => {
                    setAuthType(e.target.value as ExternalCredentialAuthType);
                    setError(null);
                  }}
                  className={setupInput}
                >
                  <option value="bearer">Clave (Bearer)</option>
                  <option value="header">Clave en un encabezado</option>
                  <option value="basic">Usuario y contraseña</option>
                </select>
              )}
            </SetupField>

            {authType === 'header' ? (
              <SetupField id={`${formId}-header`} label="Nombre del encabezado">
                {(aria) => (
                  <input
                    {...aria}
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={64}
                    value={headerName}
                    disabled={pending}
                    onChange={(e) => {
                      setHeaderName(e.target.value);
                      setError(null);
                    }}
                    placeholder="X-API-Key"
                    className={setupInput}
                  />
                )}
              </SetupField>
            ) : null}

            {authType === 'basic' ? (
              <SetupField id={`${formId}-user`} label="Usuario">
                {(aria) => (
                  <input
                    {...aria}
                    type="text"
                    autoComplete="off"
                    maxLength={128}
                    value={username}
                    disabled={pending}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      setError(null);
                    }}
                    placeholder="api_user"
                    className={setupInput}
                  />
                )}
              </SetupField>
            ) : null}
          </>
        ) : null}

        <SetupField id={`${formId}-secret`} label={secretLabel}>
          {(aria) => (
            <input
              {...aria}
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              value={secret}
              disabled={pending}
              onChange={(e) => {
                setSecret(e.target.value);
                setError(null);
              }}
              placeholder={isOpenRouter ? 'sk-or-v1-...' : 'Pegala acá'}
              className={setupInput}
            />
          )}
        </SetupField>

        {!isOpenRouter ? (
          <SetupField id={`${formId}-url`} label="Dirección del servicio (opcional)">
            {(aria) => (
              <input
                {...aria}
                type="url"
                autoComplete="off"
                maxLength={255}
                value={baseUrl}
                disabled={pending}
                onChange={(e) => {
                  setBaseUrl(e.target.value);
                  setError(null);
                }}
                placeholder="https://api.tuempresa.com"
                className={setupInput}
              />
            )}
          </SetupField>
        ) : null}

        <details open={identifierOpen} onToggle={(e) => setIdentifierOpen(e.currentTarget.open)}>
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-primary sm:min-h-6 sm:py-0.5">
            Nombre interno
          </summary>
          <div className="pt-2">
            <SetupField
              id={`${formId}-identifier`}
              label="Nombre interno"
              hint={
                isOpenRouter
                  ? 'Lo usan VantiOS y Sellium.'
                  : 'Minúsculas, números y guiones bajos. No se puede cambiar después.'
              }
            >
              {(aria) => (
                <input
                  {...aria}
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={48}
                  value={identifier}
                  readOnly={isEditing || isOpenRouter}
                  disabled={pending}
                  onChange={(e) => {
                    setIdentifier(e.target.value);
                    setIdentifierEdited(true);
                    setError(null);
                  }}
                  placeholder="erp_empresa"
                  className={`${setupInput} read-only:bg-surface-alt read-only:text-text-muted`}
                />
              )}
            </SetupField>
          </div>
        </details>
      </form>
    </DraftModal>
  );
}
