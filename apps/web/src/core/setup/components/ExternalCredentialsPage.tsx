'use client';

import React, { useId, useState } from 'react';
import type { ExternalCredentialDto } from '@vantegrate/api-types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Modal from '@/core/components/ui/Modal';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import {
  EXTERNAL_CREDENTIALS_QUERY_KEY,
  ExternalCredentialsApiError,
  credentialErrorMessage,
  fetchExternalCredentials,
  removeExternalCredential,
  saveExternalCredential,
} from '../externalCredentials/client';
import { SetupField, SetupPageHeader, SetupSection, setupBtn, setupBtnPrimary, setupInput } from './ui';

/** What each supported provider is for; the list itself comes from the backend. */
const PROVIDER_INFO: Record<string, { name: string; description: string }> = {
  openrouter: {
    name: 'OpenRouter',
    description:
      'La usa toda la IA de este cliente: VantiOS, resúmenes de chat y el asistente. Si no cargás una, se usa la de Vantegrate.',
  },
};

const dateFormat = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires',
  day: 'numeric',
  month: 'numeric',
  year: 'numeric',
});

function stateText(c: ExternalCredentialDto): string {
  if (!c.configured) return 'Usa la de Vantegrate';
  const parts = ['Configurada', `termina en …${c.last4 ?? ''}`];
  if (c.validatedAt) parts.push(`validada el ${dateFormat.format(new Date(c.validatedAt))}`);
  return parts.join(' · ');
}

/**
 * Setup → Credenciales externas (S12). Per-provider keys the client brings (OpenRouter today).
 * The secret is write-only: it lives in the modal's field until the submit and is never read back,
 * kept in the query cache or shown; the list only carries the last four characters.
 */
export function ExternalCredentialsPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [editing, setEditing] = useState<ExternalCredentialDto | null>(null);
  const [removing, setRemoving] = useState<ExternalCredentialDto | null>(null);

  const query = useQuery({
    queryKey: EXTERNAL_CREDENTIALS_QUERY_KEY,
    queryFn: fetchExternalCredentials,
    retry: false,
  });

  const replaceEntry = (saved: ExternalCredentialDto) =>
    queryClient.setQueryData<ExternalCredentialDto[]>(EXTERNAL_CREDENTIALS_QUERY_KEY, (old) =>
      (old ?? []).map((c) => (c.provider === saved.provider ? saved : c)),
    );

  const remove = useMutation({
    mutationFn: (provider: string) => removeExternalCredential(provider),
    onSuccess: (saved) => {
      replaceEntry(saved);
      setRemoving(null);
      toast({ title: 'Credencial quitada. Se usa la de Vantegrate.', type: 'success' });
    },
    onError: (err: unknown) => {
      setRemoving(null);
      toast({ title: credentialErrorMessage(err), type: 'error' });
    },
  });

  const forbidden = query.error instanceof ExternalCredentialsApiError && query.error.status === 403;

  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Integraciones' },
          { label: 'Credenciales externas' },
        ]}
        title="Credenciales externas"
        description="Las claves de tu organización para servicios externos. Se guardan cifradas, se validan al cargarlas y nunca se vuelven a mostrar."
      />

      {query.isPending ? (
        <p className="text-sm text-text-muted">Cargando credenciales…</p>
      ) : forbidden ? (
        <p role="alert" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
          No tenés permiso para administrar credenciales externas. Pedile acceso a quien gestione tu organización.
        </p>
      ) : query.isError ? (
        <div role="alert" className="rounded-xl border border-status-danger/40 bg-status-danger/10 p-5 text-sm text-status-danger">
          <p>No se pudieron cargar las credenciales.</p>
          <button type="button" className={`${setupBtnPrimary} mt-3`} onClick={() => void query.refetch()}>
            Reintentar
          </button>
        </div>
      ) : (
        <SetupSection id="credenciales-proveedores" title="Proveedores">
          <ul className="divide-y divide-border-subtle">
            {query.data.map((c) => {
              const info = PROVIDER_INFO[c.provider] ?? { name: c.provider, description: '' };
              return (
                <li key={c.provider} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-text-main">{info.name}</p>
                    {c.configured ? <p className="text-sm text-text-main">{c.label}</p> : null}
                    {info.description ? <p className="text-sm text-text-muted">{info.description}</p> : null}
                    <p className="text-sm text-text-main">{stateText(c)}</p>
                  </div>
                  <div className="flex gap-2">
                    <button type="button" className={setupBtnPrimary} onClick={() => setEditing(c)}>
                      {c.configured ? 'Reemplazar' : 'Cargar'}
                    </button>
                    {c.configured ? (
                      <button type="button" className={setupBtn} onClick={() => setRemoving(c)}>
                        Quitar
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </SetupSection>
      )}

      {editing ? (
        <CredentialModal
          key={editing.provider}
          credential={editing}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            replaceEntry(saved);
            setEditing(null);
            toast({ title: 'Credencial guardada y validada.', type: 'success' });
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
        description="VantiOS y el resto de la IA vuelven a usar la clave de Vantegrate"
        message={`Se borra la clave de ${removing ? (PROVIDER_INFO[removing.provider]?.name ?? removing.provider) : ''} de este cliente.`}
        confirmLabel="Quitar"
        cancelLabel="Cancelar"
        destructive
      />
    </div>
  );
}

function CredentialModal({
  credential,
  onClose,
  onSaved,
}: {
  credential: ExternalCredentialDto;
  onClose: () => void;
  onSaved: (saved: ExternalCredentialDto) => void;
}) {
  const formId = useId();
  const name = PROVIDER_INFO[credential.provider]?.name ?? credential.provider;
  const [secret, setSecret] = useState('');
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const value = secret.trim();
    if (value === '') {
      setError('Pegá la clave para guardarla.');
      return;
    }
    setError(null);
    setPending(true);
    try {
      const trimmed = label.trim();
      const saved = await saveExternalCredential(credential.provider, {
        secret: value,
        ...(trimmed ? { label: trimmed } : {}),
      });
      setSecret('');
      onSaved(saved);
    } catch (err) {
      setError(credentialErrorMessage(err));
      setPending(false);
    }
  };

  const footer = (
    <div className="flex items-center justify-end gap-3">
      <button type="button" className={setupBtn} onClick={onClose} disabled={pending}>
        Cancelar
      </button>
      <button type="submit" form={formId} className={setupBtnPrimary} disabled={pending} aria-busy={pending}>
        {pending ? 'Validando…' : 'Guardar'}
      </button>
    </div>
  );

  return (
    <Modal
      open
      onClose={pending ? () => {} : onClose}
      title={credential.configured ? `Reemplazar la clave de ${name}` : `Cargar la clave de ${name}`}
      description={`La clave se valida con ${name} antes de guardarla y no se vuelve a mostrar.`}
      size="sm"
      footer={footer}
    >
      <form id={formId} onSubmit={submit} className="space-y-4 py-1" noValidate>
        {error ? (
          <div role="alert" className="rounded-lg border border-status-danger/25 bg-status-danger-soft p-3 text-sm font-medium text-status-danger">
            {error}
          </div>
        ) : null}
        <SetupField id={`${formId}-secret`} label="Clave">
          {(aria) => (
            <input
              {...aria}
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              value={secret}
              onChange={(e) => {
                setSecret(e.target.value);
                setError(null);
              }}
              className={setupInput}
            />
          )}
        </SetupField>
        <SetupField id={`${formId}-label`} label="Nombre (opcional)" hint="Para reconocerla, por ejemplo «Clave de producción».">
          {(aria) => (
            <input
              {...aria}
              type="text"
              autoComplete="off"
              maxLength={80}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className={setupInput}
            />
          )}
        </SetupField>
      </form>
    </Modal>
  );
}
