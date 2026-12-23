'use client';

import React, { useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Mail, Plus } from 'lucide-react';
import type { EmailMailboxDto } from '@vantegrate/api-types';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import { useToast } from '@/core/components/ui/Toast';
import {
  EMAIL_MAILBOXES_QUERY_KEY,
  EmailMailboxApiError,
  deleteEmailMailbox,
  emailMessagesQueryKey,
  fetchEmailMailboxes,
  fetchEmailMessages,
  mailboxErrorMessage,
} from '../emailMailboxes/client';
import { CreateMailboxModal } from './emailMailboxes/CreateMailboxModal';
import { MailboxDetail } from './emailMailboxes/MailboxDetail';
import { MailboxList } from './emailMailboxes/MailboxList';
import { RecentMail } from './emailMailboxes/MessagesPanel';
import { ListSkeleton } from './emailMailboxes/Skeleton';
import { setupBtn, setupBtnPrimary, SetupEmpty, SetupPageHeader } from './ui';

const MAILBOX_PARAM = 'casilla';

/**
 * Setup → Integraciones → Correo.
 *
 * The mailboxes of the organization with their latest mails; opening one shows its address and its
 * settings. Governed by `tool.email-mailbox:execute` in Conjuntos de permisos. No secret lives here:
 * the direct reading only names a credential of Setup → Credenciales externas.
 */
export function EmailMailboxesPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const router = useRouter();
  const pathname = usePathname() ?? '';
  const searchParams = useSearchParams();
  // The URL is the state of the page: `?casilla=<key>` opens the detail of that mailbox.
  const selectedKey = searchParams?.get(MAILBOX_PARAM) ?? null;
  const openMailbox = (key: string) =>
    router.push(`${pathname}?${MAILBOX_PARAM}=${encodeURIComponent(key)}`, { scroll: false });
  const backToList = () => router.push(pathname, { scroll: false });
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<EmailMailboxDto | null>(null);

  const query = useQuery({
    queryKey: EMAIL_MAILBOXES_QUERY_KEY,
    queryFn: fetchEmailMailboxes,
    retry: false,
  });

  const forbidden = query.error instanceof EmailMailboxApiError && query.error.status === 403;
  const mailboxes = useMemo(() => query.data?.mailboxes ?? [], [query.data]);
  const selected = selectedKey ? (mailboxes.find((m) => m.key === selectedKey) ?? null) : null;
  const unknownKey = selectedKey !== null && !query.isPending && !query.isError && !selected;

  const remove = useMutation({
    mutationFn: (id: string) => deleteEmailMailbox(id),
    onSuccess: (_res, id) => {
      queryClient.setQueryData(EMAIL_MAILBOXES_QUERY_KEY, (old: typeof query.data) =>
        old ? { ...old, mailboxes: old.mailboxes.filter((m) => m.id !== id) } : old,
      );
      setRemoving(null);
      backToList();
      toast({ title: 'Casilla eliminada.', type: 'success' });
    },
    onError: (err: unknown) => {
      setRemoving(null);
      toast({ title: mailboxErrorMessage(err), type: 'error' });
    },
  });

  const inbox = useQueries({
    queries: (selectedKey && selected ? [] : mailboxes).map((m) => ({
      queryKey: emailMessagesQueryKey(m.id),
      queryFn: () => fetchEmailMessages(m.id),
      retry: false,
    })),
  });
  const entries = mailboxes.map((mailbox, i) => ({ mailbox, messages: inbox[i]?.data }));
  const recent = entries
    .flatMap(({ mailbox, messages }) =>
      (messages ?? []).map((message) => ({ message, mailboxId: mailbox.id, mailboxName: mailbox.name })),
    )
    .sort((a, b) => b.message.receivedAt.localeCompare(a.message.receivedAt));
  const loading = query.isPending || inbox.some((q) => q.isLoading);

  const canCreate = !query.isPending && !forbidden && !query.isError;

  const removeDialog = (
    <RemoveDialog
      mailbox={removing}
      onClose={() => setRemoving(null)}
      onConfirm={(m) => {
        if (!remove.isPending) remove.mutate(m.id);
      }}
    />
  );

  if (selected) {
    return (
      <>
        <MailboxDetail key={selected.id} mailbox={selected} onRemove={() => setRemoving(selected)} />
        {removeDialog}
      </>
    );
  }

  return (
    <div className="space-y-5">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Integraciones' },
          { label: 'Correo' },
        ]}
        title="Correo"
        description="Reenviá tus facturas a una casilla y Arconte las lee solo."
        actions={
          canCreate && mailboxes.length > 0 ? (
            <button type="button" className={setupBtnPrimary} onClick={() => setCreating(true)}>
              <Plus className="size-4" aria-hidden="true" />
              Nueva casilla
            </button>
          ) : undefined
        }
      />

      {unknownKey ? (
        <p
          role="status"
          className="rounded-lg border border-status-info bg-status-info-soft px-3 py-2.5 text-sm font-semibold text-status-info"
        >
          No encontramos esa casilla. Puede que se haya eliminado: elegí otra de la lista.
        </p>
      ) : null}

      {loading ? (
        <ListSkeleton />
      ) : forbidden ? (
        <p
          role="alert"
          className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main"
        >
          No tenés permiso para administrar las casillas de correo. Pedile acceso a quien gestione
          tu organización.
        </p>
      ) : query.isError ? (
        <div
          role="alert"
          className="rounded-xl border border-status-danger/40 bg-status-danger-soft p-5 text-sm text-status-danger"
        >
          <p>No se pudieron cargar las casillas.</p>
          <button
            type="button"
            className={`${setupBtnPrimary} mt-3`}
            onClick={() => void query.refetch()}
          >
            Reintentar
          </button>
        </div>
      ) : mailboxes.length === 0 ? (
        <SetupEmpty
          icon={Mail}
          title="Todavía no hay casillas de correo"
          description="Creá una casilla para recibir facturas por correo: te damos una dirección y los adjuntos que lleguen a ella entran a Arconte."
          action={
            <button type="button" className={setupBtn} onClick={() => setCreating(true)}>
              <Plus className="size-4" aria-hidden="true" />
              Nueva casilla
            </button>
          }
        />
      ) : (
        <>
          <MailboxList entries={entries} onOpen={openMailbox} onRemove={setRemoving} />
          <RecentMail
            rows={recent}
            mailboxes={mailboxes}
            failed={inbox.some((q) => q.isError)}
            onRetry={() => inbox.filter((q) => q.isError).forEach((q) => void q.refetch())}
          />
        </>
      )}

      {creating && query.data ? (
        <CreateMailboxModal
          onClose={() => setCreating(false)}
          onCreated={(created) => {
            queryClient.setQueryData(EMAIL_MAILBOXES_QUERY_KEY, {
              ...query.data!,
              mailboxes: [...query.data!.mailboxes, created],
            });
            openMailbox(created.key);
            setCreating(false);
            toast({ title: 'Casilla creada.', type: 'success' });
          }}
        />
      ) : null}
      {removeDialog}
    </div>
  );
}

function RemoveDialog({
  mailbox,
  onClose,
  onConfirm,
}: {
  mailbox: EmailMailboxDto | null;
  onClose: () => void;
  onConfirm: (m: EmailMailboxDto) => void;
}) {
  return (
    <ConfirmDialog
      open={mailbox !== null}
      onClose={onClose}
      onCancel={onClose}
      onConfirm={() => {
        if (mailbox) onConfirm(mailbox);
      }}
      title={`Eliminar «${mailbox?.name ?? ''}»`}
      description="Se elimina la casilla y su lista de correos recibidos."
      message={`Se elimina la casilla «${mailbox?.name ?? ''}» y su lista de correos. Los documentos que ya entraron a Arconte se conservan. Esta acción no se puede deshacer.`}
      confirmLabel="Eliminar"
      cancelLabel="Cancelar"
      destructive
    />
  );
}
