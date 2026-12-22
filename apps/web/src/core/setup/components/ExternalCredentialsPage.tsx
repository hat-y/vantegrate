'use client';

import React, { useId, useMemo, useState } from 'react';
import { KeyRound, Plus } from 'lucide-react';
import type { ExternalCredentialDto, ExternalCredentialRequest } from '@vantegrate/api-types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import Modal from '@/core/components/ui/Modal';
import { useToast } from '@/core/components/ui/Toast';
import {
  EXTERNAL_CREDENTIALS_QUERY_KEY,
  ExternalCredentialsApiError,
  credentialErrorMessage,
  fetchExternalCredentials,
  removeExternalCredential,
  saveExternalCredential,
  type ExternalCredentialAuthType,
} from '../externalCredentials/client';
import { SetupField, SetupPageHeader, setupBtn, setupBtnPrimary, setupInput } from './ui';

const OPENROUTER_KEY = 'openrouter';
const KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const HEADER_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const CHANNEL_MANAGED_PREFIX = 'meta_cloud_';
const MANAGED_NOTICE = 'Se administra desde Integraciones de canales';

const isChannelManaged = (c: ExternalCredentialDto) => c.provider.startsWith(CHANNEL_MANAGED_PREFIX);

const dateFormat = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

function formatAuthChip(c: ExternalCredentialDto): string {
  if (c.authType === 'header') {
    return c.headerName ? `Header · ${c.headerName}` : 'Header personalizado';
  }
  if (c.authType === 'basic') {
    return c.username ? `Basic · ${c.username}` : 'Basic';
  }
  return 'Bearer token';
}

function formatSecretDate(c: ExternalCredentialDto): string {
  if (c.validatedAt) return `Validada ${dateFormat.format(new Date(c.validatedAt))}`;
  if (c.updatedAt) return `Guardada ${dateFormat.format(new Date(c.updatedAt))}`;
  return '';
}

function slugifyIdentifier(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

function sortCredentials(list: ExternalCredentialDto[]): ExternalCredentialDto[] {
  return [...list].sort((a, b) => {
    if (a.provider === OPENROUTER_KEY && b.provider !== OPENROUTER_KEY) return -1;
    if (b.provider === OPENROUTER_KEY && a.provider !== OPENROUTER_KEY) return 1;
    return a.label.localeCompare(b.label, 'es');
  });
}

/**
 * Setup → Integraciones → Credenciales externas.
 *
 * Unified encrypted credential store per tenant (OpenRouter and custom external services).
 * Secrets are write-only: never read back, kept in query cache, or shown after submit.
 * Governed by `tool.external-credentials:execute` in Permission Sets.
 */
export function ExternalCredentialsPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [modalState, setModalState] = useState<
    { open: false } | { open: true; editing: ExternalCredentialDto | null }
  >({ open: false });
  const [removing, setRemoving] = useState<ExternalCredentialDto | null>(null);

  const query = useQuery({
    queryKey: EXTERNAL_CREDENTIALS_QUERY_KEY,
    queryFn: fetchExternalCredentials,
    retry: false,
  });

  const upsertEntry = (saved: ExternalCredentialDto) =>
    queryClient.setQueryData<ExternalCredentialDto[]>(EXTERNAL_CREDENTIALS_QUERY_KEY, (old) => {
      const current = old ?? [];
      const exists = current.some((c) => c.provider === saved.provider);
      const next = exists
        ? current.map((c) => (c.provider === saved.provider ? saved : c))
        : [...current, saved];
      return sortCredentials(next);
    });

  const remove = useMutation({
    mutationFn: (provider: string) => removeExternalCredential(provider),
    onSuccess: (_res, provider) => {
      queryClient.setQueryData<ExternalCredentialDto[]>(EXTERNAL_CREDENTIALS_QUERY_KEY, (old) =>
        (old ?? []).filter((c) => c.provider !== provider),
      );
      setRemoving(null);
      toast({ title: 'Credencial eliminada.', type: 'success' });
    },
    onError: (err: unknown) => {
      setRemoving(null);
      toast({ title: credentialErrorMessage(err), type: 'error' });
    },
  });

  const forbidden =
    query.error instanceof ExternalCredentialsApiError && query.error.status === 403;
  const rows = useMemo(() => (query.data ?? []).filter((c) => c.configured), [query.data]);
  const hasOpenRouter = rows.some((c) => c.provider === OPENROUTER_KEY);

  const columns = useMemo<DataTableColumn<ExternalCredentialDto>[]>(
    () => [
      {
        key: 'label',
        header: 'Credencial',
        minWidth: 200,
        cell: (c) => (
          <span className="block truncate font-semibold text-text-main" title={c.label}>
            {c.label}
          </span>
        ),
      },
      {
        key: 'authType',
        header: 'Autenticación',
        width: 190,
        cell: (c) => (
          <span className="inline-flex max-w-full items-center truncate rounded-md border border-border-subtle bg-surface-workspace px-2.5 py-0.5 text-xs font-medium text-text-main">
            {formatAuthChip(c)}
          </span>
        ),
      },
      {
        key: 'baseUrl',
        header: 'URL base',
        minWidth: 200,
        cell: (c) =>
          c.baseUrl ? (
            <span className="block truncate text-xs text-text-muted" title={c.baseUrl}>
              {c.baseUrl}
            </span>
          ) : (
            <span className="text-xs text-text-muted">—</span>
          ),
      },
      {
        key: 'secret',
        header: 'Secreto',
        width: 175,
        cell: (c) => (
          <div className="whitespace-nowrap">
            <div className="font-mono text-xs font-semibold text-text-main">
              ••••{c.last4 ?? ''}
            </div>
            {formatSecretDate(c) ? (
              <div className="mt-0.5 text-xs text-text-muted">{formatSecretDate(c)}</div>
            ) : null}
          </div>
        ),
      },
      {
        key: 'actions',
        header: 'Acciones',
        align: 'right',
        width: 196,
        cell: (c) =>
          isChannelManaged(c) ? (
            <span className="text-xs text-text-muted">{MANAGED_NOTICE}</span>
          ) : (
            <div className="inline-flex items-center justify-end gap-2">
              <button
                type="button"
                className={`${setupBtn} min-h-8 px-2.5 py-1 text-xs`}
                onClick={() => setModalState({ open: true, editing: c })}
              >
                Reemplazar
              </button>
              <button
                type="button"
                className={`${setupBtn} min-h-8 px-2.5 py-1 text-xs text-status-danger hover:bg-status-danger/10`}
                onClick={() => setRemoving(c)}
              >
                Quitar
              </button>
            </div>
          ),
      },
    ],
    [],
  );

  const canCreate = !query.isPending && !forbidden && !query.isError;

  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Integraciones' },
          { label: 'Credenciales externas' },
        ]}
        title="Credenciales externas"
        description="Claves y tokens de servicios externos de esta organización. Se guardan cifradas y nunca vuelven a mostrarse."
        actions={
          canCreate ? (
            <button
              type="button"
              className={setupBtnPrimary}
              onClick={() => setModalState({ open: true, editing: null })}
            >
              <Plus className="size-4" aria-hidden="true" />
              Nueva credencial
            </button>
          ) : undefined
        }
      />

      {query.isPending ? (
        <p className="text-sm text-text-muted">Cargando credenciales…</p>
      ) : forbidden ? (
        <p
          role="alert"
          className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main"
        >
          No tenés permiso para administrar credenciales externas. Pedile acceso a quien gestione tu
          organización.
        </p>
      ) : query.isError ? (
        <div
          role="alert"
          className="rounded-xl border border-status-danger/40 bg-status-danger/10 p-5 text-sm text-status-danger"
        >
          <p>No se pudieron cargar las credenciales.</p>
          <button
            type="button"
            className={`${setupBtnPrimary} mt-3`}
            onClick={() => void query.refetch()}
          >
            Reintentar
          </button>
        </div>
      ) : rows.length === 0 ? (
        <section className="rounded-xl border border-border-subtle bg-surface px-6 py-12 text-center">
          <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-xl border border-border-subtle bg-surface-workspace text-text-main">
            <KeyRound className="size-5" aria-hidden="true" />
          </div>
          <h2 className="font-display text-base font-semibold text-text-main">
            No hay credenciales cargadas
          </h2>
          <p className="mx-auto mt-1.5 max-w-[46ch] text-sm text-text-muted">
            Agregá credenciales externas (OpenRouter, ERPs, webhooks o APIs) para almacenarlas
            cifradas y referenciarlas por identificador.
          </p>
          <button
            type="button"
            className={`${setupBtn} mt-4`}
            onClick={() => setModalState({ open: true, editing: null })}
          >
            <Plus className="size-4" aria-hidden="true" />
            Nueva credencial
          </button>
        </section>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
          <DataTable
            rows={rows}
            columns={columns}
            rowKey={(c) => c.provider}
            ariaLabel="Credenciales externas"
            renderMobileCard={(c) => (
              <article className="space-y-3 rounded-xl border border-border-subtle bg-surface p-4">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-semibold text-text-main">{c.label}</p>
                  <span className="inline-flex shrink-0 items-center rounded-md border border-border-subtle bg-surface-workspace px-2 py-0.5 text-xs font-medium text-text-main">
                    {formatAuthChip(c)}
                  </span>
                </div>
                <div className="space-y-1.5 border-t border-border-subtle pt-2.5 text-xs">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="shrink-0 text-text-muted">URL base</span>
                    <span className="truncate text-right text-text-main" title={c.baseUrl ?? ''}>
                      {c.baseUrl ?? '—'}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="shrink-0 text-text-muted">Secreto</span>
                    <span className="whitespace-nowrap text-right text-text-main">
                      <span className="font-mono font-semibold">••••{c.last4 ?? ''}</span>
                      {formatSecretDate(c) ? ` · ${formatSecretDate(c)}` : ''}
                    </span>
                  </div>
                </div>
                {isChannelManaged(c) ? (
                  <p className="border-t border-border-subtle pt-2.5 text-xs text-text-muted">
                    {MANAGED_NOTICE}
                  </p>
                ) : (
                  <div className="flex gap-2 border-t border-border-subtle pt-2.5">
                    <button
                      type="button"
                      className={`${setupBtn} flex-1`}
                      onClick={() => setModalState({ open: true, editing: c })}
                    >
                      Reemplazar
                    </button>
                    <button
                      type="button"
                      className={`${setupBtn} flex-1 text-status-danger hover:bg-status-danger/10`}
                      onClick={() => setRemoving(c)}
                    >
                      Quitar
                    </button>
                  </div>
                )}
              </article>
            )}
          />
        </div>
      )}

      {modalState.open ? (
        <CredentialModal
          key={modalState.editing?.provider ?? 'new'}
          editing={modalState.editing}
          defaultToCustom={hasOpenRouter}
          onClose={() => setModalState({ open: false })}
          onSaved={(saved) => {
            upsertEntry(saved);
            setModalState({ open: false });
            toast({
              title:
                saved.provider === OPENROUTER_KEY
                  ? 'Credencial guardada y validada.'
                  : 'Credencial guardada.',
              type: 'success',
            });
          }}
        />
      ) : null}

      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing && !remove.isPending) remove.mutate(removing.provider);
        }}
        title="Quitar credencial"
        description="Se eliminará la clave cifrada de esta organización."
        message={`Se borra la credencial «${removing?.label ?? ''}». Esta acción no se puede deshacer.`}
        confirmLabel="Quitar"
        cancelLabel="Cancelar"
        destructive
      />
    </div>
  );
}

function CredentialModal({
  editing,
  defaultToCustom,
  onClose,
  onSaved,
}: {
  editing: ExternalCredentialDto | null;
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

    const cleanProvider = isOpenRouter ? OPENROUTER_KEY : identifier.trim();
    if (!KEY_PATTERN.test(cleanProvider)) {
      setError('El identificador solo admite minúsculas, números, guiones bajos o medios.');
      return;
    }

    const cleanSecret = secret.trim();
    if (!cleanSecret) {
      setError('Pegá el secreto para guardarlo.');
      return;
    }

    const cleanLabel = label.trim();
    if (!isOpenRouter && !cleanLabel) {
      setError('Ingresá un nombre para reconocer la credencial.');
      return;
    }

    const cleanHeader = headerName.trim();
    if (!isOpenRouter && authType === 'header' && !HEADER_PATTERN.test(cleanHeader)) {
      setError('Ingresá un nombre de header válido (por ejemplo X-API-Key).');
      return;
    }

    const cleanUsername = username.trim();
    if (!isOpenRouter && authType === 'basic' && !cleanUsername) {
      setError('Ingresá el usuario para autenticación Basic.');
      return;
    }

    const cleanBaseUrl = baseUrl.trim();
    if (
      !isOpenRouter &&
      cleanBaseUrl &&
      !cleanBaseUrl.startsWith('https://') &&
      !cleanBaseUrl.startsWith('http://')
    ) {
      setError('La URL base debe comenzar con https:// o http://.');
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

  const secretLabel = isOpenRouter
    ? 'API key de OpenRouter'
    : authType === 'basic'
      ? 'Contraseña'
      : authType === 'header'
        ? 'Valor del header (API key)'
        : 'Bearer token';

  const footer = (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
      <button type="button" className={setupBtn} onClick={onClose} disabled={pending}>
        Cancelar
      </button>
      <button
        type="submit"
        form={formId}
        className={setupBtnPrimary}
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
    </div>
  );

  return (
    <Modal
      open
      onClose={pending ? () => {} : onClose}
      title={isEditing ? `Reemplazar «${editing.label}»` : 'Nueva credencial externa'}
      description="El secreto se guarda cifrado y nunca vuelve a mostrarse en texto plano."
      size="sm"
      footer={footer}
    >
      <form id={formId} onSubmit={submit} className="space-y-4 py-1" noValidate>
        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-status-danger/25 bg-status-danger-soft p-3 text-sm font-medium text-status-danger"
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
                <option value="openrouter">OpenRouter (IA de la organización)</option>
                <option value="custom">Otro servicio / API externa</option>
              </select>
            )}
          </SetupField>
        ) : null}

        <div className="space-y-1.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                  placeholder={isOpenRouter ? 'OpenRouter' : 'Ej.: ERP de la empresa'}
                  className={setupInput}
                />
              )}
            </SetupField>

            <SetupField id={`${formId}-key`} label="Identificador">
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
                  className={`${setupInput} font-mono text-xs read-only:bg-surface-alt read-only:text-text-muted`}
                />
              )}
            </SetupField>
          </div>
          <p className="text-xs text-text-muted">
            {isOpenRouter
              ? 'Identificador interno usado automáticamente por VantiOS y Sellium.'
              : 'Minúsculas, números y guiones bajos. Las integraciones la referencian por este identificador.'}
          </p>
        </div>

        {!isOpenRouter ? (
          <>
            <div
              className={
                authType === 'bearer'
                  ? 'grid grid-cols-1 gap-3'
                  : 'grid grid-cols-1 gap-3 sm:grid-cols-2'
              }
            >
              <SetupField id={`${formId}-auth`} label="Autenticación">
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
                    <option value="bearer">Bearer token (Authorization)</option>
                    <option value="header">Header personalizado (API Key)</option>
                    <option value="basic">Basic (Usuario y contraseña)</option>
                  </select>
                )}
              </SetupField>

              {authType === 'header' ? (
                <SetupField id={`${formId}-header`} label="Nombre del header">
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
                      className={`${setupInput} font-mono text-xs`}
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
            </div>

            <SetupField id={`${formId}-url`} label="URL base (opcional)">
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
              placeholder={isOpenRouter ? 'sk-or-v1-...' : 'Pegá el secreto aquí'}
              className={setupInput}
            />
          )}
        </SetupField>
      </form>
    </Modal>
  );
}
