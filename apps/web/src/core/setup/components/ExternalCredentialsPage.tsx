'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { KeyRound, Plus } from 'lucide-react';
import type { ExternalCredentialDto } from '@vantegrate/api-types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Modal from '@/core/components/ui/Modal';
import { useToast } from '@/core/components/ui/Toast';
import { EMAIL_MAILBOXES_QUERY_KEY } from '../emailMailboxes/client';
import {
  EXTERNAL_CREDENTIALS_QUERY_KEY,
  ExternalCredentialsApiError,
  credentialErrorMessage,
  fetchExternalCredentials,
  removeExternalCredential,
} from '../externalCredentials/client';
import { CredentialDetail } from './externalCredentials/CredentialDetail';
import { CredentialList } from './externalCredentials/CredentialList';
import { CredentialModal } from './externalCredentials/CredentialModal';
import {
  CREDENTIAL_PARAM,
  CREDENTIALS_HREF,
  OPENROUTER_KEY,
  useMailboxUsage,
} from './externalCredentials/shared';
import { SetupBreadcrumbs } from './SetupBreadcrumbs';
import { LoadFailure } from './ui/LoadFailure';
import { setupBtn, setupBtnPrimary, SetupEmpty, SetupPageHeader } from './ui';

const CRUMBS = [{ label: 'Configuración', href: '/setup' }, { label: 'Integraciones' }];
const DETAIL_CRUMBS = [...CRUMBS, { label: 'Credenciales externas', href: CREDENTIALS_HREF }];

function sortCredentials(list: ExternalCredentialDto[]): ExternalCredentialDto[] {
  return [...list].sort((a, b) => {
    if (a.provider === OPENROUTER_KEY && b.provider !== OPENROUTER_KEY) return -1;
    if (b.provider === OPENROUTER_KEY && a.provider !== OPENROUTER_KEY) return 1;
    return a.label.localeCompare(b.label, 'es');
  });
}

/** As tall as the list it stands for, so nothing moves when the data arrives. */
function ListSkeleton() {
  return (
    <div
      aria-busy="true"
      data-setup-box=""
      className="animate-pulse divide-y divide-border-subtle overflow-hidden rounded-xl border border-border-subtle bg-surface"
    >
      <span className="sr-only">Cargando credenciales…</span>
      <div className="h-32 sm:h-16" />
      <div className="h-12 bg-surface-alt max-sm:hidden" />
      {[0, 1, 2].map((row) => (
        <div key={row} className="h-20 sm:h-14" />
      ))}
      <div className="h-12" />
    </div>
  );
}

/**
 * Setup → Integraciones → Credenciales externas: the list and, with `?credencial=`, the page of one.
 *
 * Secrets are write-only: never read back, kept in query cache, or shown after submit.
 * Governed by `tool.external-credentials:execute` in Permission Sets.
 */
export function ExternalCredentialsPage() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const selectedId = useSearchParams()?.get(CREDENTIAL_PARAM) ?? null;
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

  const rows = (query.data ?? []).filter((c) => c.configured);
  const usage = useMailboxUsage(rows);
  const loading = query.isPending || usage.pending;
  const forbidden =
    query.error instanceof ExternalCredentialsApiError && query.error.status === 403;
  const selected = rows.find((c) => c.provider === selectedId);

  const upsertEntry = (saved: ExternalCredentialDto) =>
    queryClient.setQueryData<ExternalCredentialDto[]>(EXTERNAL_CREDENTIALS_QUERY_KEY, (old) =>
      sortCredentials([...(old ?? []).filter((c) => c.provider !== saved.provider), saved]),
    );

  // Mailboxes read with a credential, and VantiOS answers with the OpenRouter one.
  const usedElsewhere = (provider: string) => {
    void queryClient.invalidateQueries({ queryKey: EMAIL_MAILBOXES_QUERY_KEY });
    if (provider === OPENROUTER_KEY) void queryClient.invalidateQueries({ queryKey: ['setup', 'vantios'] });
  };

  const remove = useMutation({
    mutationFn: (provider: string) => removeExternalCredential(provider),
    onSuccess: (_res, provider) => {
      if (selectedId === provider) router.replace(CREDENTIALS_HREF);
      queryClient.setQueryData<ExternalCredentialDto[]>(EXTERNAL_CREDENTIALS_QUERY_KEY, (old) =>
        (old ?? []).filter((c) => c.provider !== provider),
      );
      setRemoving(null);
      usedElsewhere(provider);
      toast({ title: 'Credencial eliminada.', type: 'success' });
    },
    onError: (err: unknown) => {
      setRemoving(null);
      toast({ title: credentialErrorMessage(err), type: 'error' });
    },
  });

  const create = () => setModalState({ open: true, editing: null });
  const edit = (editing: ExternalCredentialDto) => setModalState({ open: true, editing });

  const removingMailboxes = removing ? usage.mailboxesOf(removing) : [];
  const consequence =
    removing?.provider === OPENROUTER_KEY
      ? 'VantiOS pasa a usar la de Vantegrate.'
      : removingMailboxes.length
        ? `La usa ${removingMailboxes.map((mailbox) => `«${mailbox.name}»`).join(', ')}: deja de leer esa cuenta de correo.`
        : 'Lo que la use deja de andar.';

  let content: React.ReactNode;
  if (selectedId !== null && !query.isError) {
    const title = selected ? `Credencial ${selected.label}` : 'Credencial';
    content = (
      <>
        <div>
          <SetupBreadcrumbs crumbs={[...DETAIL_CRUMBS, { label: title }]} />
          {/* The blue panel already shows the name: the h1 is only for screen readers. */}
          <div className="sr-only">
            <SetupPageHeader crumbs={[]} title={title} />
          </div>
        </div>
        {loading ? (
          <div aria-busy="true" className="min-h-72 animate-pulse rounded-xl bg-surface-alt @[720px]/workspace:min-h-48">
            <span className="sr-only">Cargando credencial…</span>
          </div>
        ) : selected ? (
          <CredentialDetail
            credential={selected}
            mailboxes={usage.mailboxesOf(selected)}
            onEdit={() => edit(selected)}
            onRemove={() => setRemoving(selected)}
          />
        ) : (
          <p role="alert" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
            No encontramos esa credencial.{' '}
            <Link href={CREDENTIALS_HREF} className="font-semibold text-primary underline">
              Ver todas
            </Link>
          </p>
        )}
      </>
    );
  } else {
    content = (
      <>
        <SetupPageHeader
          crumbs={[...CRUMBS, { label: 'Credenciales externas' }]}
          title="Credenciales externas"
          description="Una vez guardadas, nadie puede volver a verlas."
          actions={
            query.isError ? undefined : (
              <button type="button" className={setupBtnPrimary} disabled={loading} onClick={create}>
                <Plus className="size-4" aria-hidden="true" />
                Nueva credencial
              </button>
            )
          }
        />

        {forbidden ? (
          <p
            role="alert"
            data-setup-box=""
            className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main"
          >
            No tenés permiso para administrar credenciales externas. Pedile acceso a quien gestione tu
            organización.
          </p>
        ) : query.isError ? (
          <LoadFailure message="No se pudieron cargar las credenciales." onRetry={() => void query.refetch()} />
        ) : loading ? (
          <ListSkeleton />
        ) : rows.length === 0 ? (
          <SetupEmpty
            icon={KeyRound}
            title="No hay credenciales cargadas"
            description="Agregá las claves de los servicios que usa tu empresa. Se guardan cifradas."
            action={
              <button type="button" className={setupBtn} onClick={create}>
                <Plus className="size-4" aria-hidden="true" />
                Nueva credencial
              </button>
            }
          />
        ) : (
          <CredentialList
            credentials={rows}
            mailboxesOf={usage.mailboxesOf}
            onEdit={edit}
            onRemove={setRemoving}
          />
        )}
      </>
    );
  }

  return (
    <div className="space-y-6">
      {content}

      {modalState.open ? (
        <CredentialModal
          key={modalState.editing?.provider ?? 'new'}
          editing={modalState.editing}
          taken={(query.data ?? []).filter((c) => c.configured).map((c) => c.provider)}
          defaultToCustom={rows.some((c) => c.provider === OPENROUTER_KEY)}
          onClose={() => setModalState({ open: false })}
          onSaved={(saved) => {
            upsertEntry(saved);
            usedElsewhere(saved.provider);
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

      <Modal
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={`Quitar «${removing?.label ?? ''}»`}
        description="Se borra la clave guardada. No se puede deshacer."
        size="sm"
        footer={
          <div className="flex gap-2 sm:justify-end">
            <button type="button" className={`${setupBtn} max-sm:flex-1`} onClick={() => setRemoving(null)}>
              Cancelar
            </button>
            <button
              type="button"
              className={`${setupBtn} text-status-danger! max-sm:flex-1`}
              disabled={remove.isPending}
              onClick={() => removing && remove.mutate(removing.provider)}
            >
              Quitar
            </button>
          </div>
        }
      >
        <p className="text-sm text-text-main">{consequence}</p>
      </Modal>
    </div>
  );
}
