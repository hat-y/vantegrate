'use client';

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Mail, Plus, Trash2 } from "lucide-react";
import type { EmailMailboxDto } from "@vantegrate/api-types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ConfirmDialog } from "@/core/components/ui/ConfirmDialog";
import DataTable, {
  type DataTableColumn,
} from "@/core/components/ui/DataTable";
import StatusBadge from "@/core/components/ui/StatusBadge";
import { useToast } from "@/core/components/ui/Toast";
import { arconteDocuments } from "@/core/modules/arconte/lib/client";
import {
  EMAIL_MAILBOXES_QUERY_KEY,
  EmailMailboxApiError,
  deleteEmailMailbox,
  emailMessagesQueryKey,
  fetchEmailMailboxes,
  fetchEmailMessages,
  mailboxErrorMessage,
} from "../emailMailboxes/client";
import { CreateMailboxModal } from "./emailMailboxes/CreateMailboxModal";
import { ForwardPanel } from "./emailMailboxes/ForwardPanel";
import { ImapPanel } from "./emailMailboxes/ImapPanel";
import { LimitsPanel } from "./emailMailboxes/LimitsPanel";
import { MessagesPanel } from "./emailMailboxes/MessagesPanel";
import { AliasRow, StatusPanel } from "./emailMailboxes/StatusPanel";
import {
  TAB_PREFIX,
  imapListNote,
  purposeLabel,
  receptionBadgeOf,
} from "./emailMailboxes/shared";
import { SetupBreadcrumbs } from "./SetupBreadcrumbs";
import {
  CellText,
  SetupPageHeader,
  SetupTabs,
  setupBtn,
  setupBtnPrimary,
  setupPanelId,
  setupTabId,
} from './ui';

const MAILBOX_PARAM = "casilla";
/** Width of the page content (not the viewport) under which the detail is laid out as on a phone. */
const PHONE_CONTENT_WIDTH = 640;

type TabId = 'mails' | 'imap' | 'forward' | 'limits';
const TAB_LABELS: Record<TabId, string> = {
  mails: 'Últimos correos',
  imap: 'Lectura (IMAP)',
  forward: 'Cómo reenviar',
  limits: 'Límites',
};
const TAB_ORDER: TabId[] = ['mails', 'imap', 'forward', 'limits'];

/**
 * Setup → Integraciones → Correo.
 *
 * A table of the mailboxes of the organization; opening one shows its status, its latest mails,
 * the direct IMAP reading, how to forward and its limits. Governed by `tool.email-mailbox:execute`
 * in Conjuntos de permisos. No secret lives here: the IMAP reading only names a credential of
 * Setup → Credenciales externas.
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

  const columns = useMemo<DataTableColumn<EmailMailboxDto>[]>(
    () => [
      {
        key: 'name',
        header: 'Nombre',
        minWidth: 180,
        cell: (m) => (
          <button
            type="button"
            aria-label={`Abrir casilla ${m.name}`}
            onClick={() => openMailbox(m.key)}
            className="block w-full min-w-0 truncate rounded text-left font-semibold text-text-main hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            title={m.name}
          >
            {m.name}
          </button>
        ),
      },
      {
        key: 'alias',
        header: 'Dirección',
        minWidth: 260,
        cell: (m) =>
          m.aliasAddress ? (
            <CellText text={m.aliasAddress} className="text-xs" />
          ) : (
            <span className="text-xs text-text-muted">Sin dirección</span>
          ),
      },
      {
        key: 'purpose',
        header: 'Destino',
        width: 110,
        cell: (m) => <span className="text-text-main">{purposeLabel(m.purpose)}</span>,
      },
      {
        key: "reception",
        header: "Estado",
        width: 280,
        cell: (m) => {
          const r = receptionBadgeOf(m);
          const note = imapListNote(m);
          return (
            <div className="min-w-0 space-y-1">
              <StatusBadge status={r.status}>{r.label}</StatusBadge>
              {note ? (
                <p
                  className={`text-xs ${m.imap?.lastError ? "text-status-danger" : "text-text-muted"}`}
                >
                  {note}
                </p>
              ) : null}
            </div>
          );
        },
      },
    ],
    [],
  );

  const canCreate = !query.isPending && !forbidden && !query.isError;

  if (selected) {
    return (
      <MailboxDetail
        key={selected.id}
        mailbox={selected}
        onBack={backToList}
        onRemove={() => setRemoving(selected)}
        dialog={
          <RemoveDialog
            mailbox={removing}
            onClose={() => setRemoving(null)}
            onConfirm={(m) => {
              if (!remove.isPending) remove.mutate(m.id);
            }}
          />
        }
      />
    );
  }

  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Integraciones' },
          { label: 'Correo' },
        ]}
        title="Correo"
        description="Cada casilla recibe correos con facturas y remitos y manda sus adjuntos a Arconte. Reenviá el correo de tu empresa a la dirección de la casilla o dejá que Vantegrate lo lea por IMAP."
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

      {query.isPending ? (
        <p className="text-sm text-text-muted">Cargando casillas…</p>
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
        <section className="rounded-xl border border-border-subtle bg-surface px-6 py-12 text-center">
          <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-xl border border-border-subtle bg-surface-workspace text-text-main">
            <Mail className="size-5" aria-hidden="true" />
          </div>
          <h2 className="font-display text-base font-semibold text-text-main">
            Todavía no hay casillas de correo
          </h2>
          <p className="mx-auto mt-1.5 max-w-[46ch] text-sm text-text-muted">
            Creá una casilla para recibir facturas por correo: te damos una dirección y los
            adjuntos que lleguen a ella entran a Arconte.
          </p>
          <button type="button" className={`${setupBtn} mt-4`} onClick={() => setCreating(true)}>
            <Plus className="size-4" aria-hidden="true" />
            Nueva casilla
          </button>
        </section>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
          <DataTable
            rows={mailboxes}
            columns={columns}
            rowKey={(m) => m.id}
            ariaLabel="Casillas de correo"
            onRowClick={(m) => openMailbox(m.key)}
            renderMobileCard={(m) => {
              const r = receptionBadgeOf(m);
              const note = imapListNote(m);
              return (
                <article className="space-y-3 p-1">
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      aria-label={`Abrir casilla ${m.name}`}
                      onClick={() => openMailbox(m.key)}
                      className="flex min-h-11 min-w-0 flex-1 items-center text-left text-sm font-semibold text-text-main focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    >
                      <span className="truncate">{m.name}</span>
                    </button>
                    <StatusBadge status={r.status}>{r.label}</StatusBadge>
                  </div>
                  {m.aliasAddress ? (
                    <AliasRow
                      address={m.aliasAddress}
                      label={`Copiar la dirección de ${m.name}`}
                    />
                  ) : null}
                  <p className="text-xs text-text-muted">
                    Destino: {purposeLabel(m.purpose)}
                  </p>
                  {note ? (
                    <p
                      className={`text-xs ${m.imap?.lastError ? "text-status-danger" : "text-text-muted"}`}
                    >
                      {note}
                    </p>
                  ) : null}
                </article>
              );
            }}
          />
        </div>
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
      title="Eliminar casilla"
      description="Se elimina la casilla y su lista de correos recibidos."
      message={`Se elimina la casilla «${mailbox?.name ?? ''}» y su lista de correos. Los documentos que ya entraron a Arconte se conservan. Esta acción no se puede deshacer.`}
      confirmLabel="Eliminar"
      cancelLabel="Cancelar"
      destructive
    />
  );
}

function MailboxDetail({
  mailbox,
  onBack,
  onRemove,
  dialog,
}: {
  mailbox: EmailMailboxDto;
  onBack: () => void;
  onRemove: () => void;
  dialog: React.ReactNode;
}) {
  const [tab, setTab] = useState<TabId>("mails");
  const rootRef = useRef<HTMLDivElement>(null);
  // Measured (not a viewport media query): the app sidebar narrows the content, so the phone
  // layout depends on the width the page actually has. Unknown (no ResizeObserver) = not a phone.
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () =>
      setPhone(el.clientWidth > 0 && el.clientWidth < PHONE_CONTENT_WIDTH);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [limitsDirty, setLimitsDirty] = useState(false);
  const [imapDirty, setImapDirty] = useState(false);
  const onLimitsDirty = useCallback((d: boolean) => setLimitsDirty(d), []);
  const onImapDirty = useCallback((d: boolean) => setImapDirty(d), []);

  const messages = useQuery({
    queryKey: emailMessagesQueryKey(mailbox.id),
    queryFn: () => fetchEmailMessages(mailbox.id),
    retry: false,
  });
  const settings = useQuery({
    queryKey: ['arconte', 'settings', 'email-intake-status'],
    queryFn: ({ signal }) => arconteDocuments.settings(signal),
    retry: false,
  });
  const needsCode = (messages.data ?? []).some((m) => m.confirmationCode);

  const tabs = TAB_ORDER.map((id) => ({
    id,
    label: TAB_LABELS[id],
    dirty: id === 'limits' ? limitsDirty : id === 'imap' ? imapDirty : false,
  }));

  const panel = (id: TabId, children: React.ReactNode) => (
    <div
      role="tabpanel"
      id={setupPanelId(TAB_PREFIX, id)}
      aria-labelledby={setupTabId(TAB_PREFIX, id)}
      hidden={tab !== id}
    >
      {children}
    </div>
  );

  const removeButton = (
    <button
      type="button"
      className={`${setupBtn} text-status-danger hover:bg-status-danger-soft`}
      onClick={onRemove}
    >
      <Trash2 className="size-4" aria-hidden="true" />
      Eliminar casilla
    </button>
  );
  const reception = receptionBadgeOf(mailbox);

  return (
    <div ref={rootRef} className="@container space-y-4 @min-[640px]:space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <SetupBreadcrumbs
            crumbs={[
              { label: "Configuración", href: "/setup" },
              { label: "Integraciones" },
              { label: "Correo" },
            ]}
          />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="font-display text-2xl font-bold text-text-main">
              {mailbox.name}
            </h1>
            <StatusBadge status={reception.status}>
              {reception.label}
            </StatusBadge>
          </div>
          <p className="mt-1 max-w-[65ch] text-sm text-text-muted">
            Estado, últimos correos, lectura directa y límites de esta casilla.
          </p>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 @min-[640px]:w-auto">
          <button
            type="button"
            className={`${setupBtn} w-full @min-[640px]:w-auto`}
            onClick={onBack}
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            Volver a casillas
          </button>
          {phone ? null : removeButton}
        </div>
      </header>

      <div className="grid items-start gap-4 @min-[1180px]:grid-cols-[minmax(0,1fr)_22rem] @min-[1180px]:gap-5">
        <div className="min-w-0 space-y-4 @min-[1180px]:col-start-2 @min-[1180px]:row-start-1">
          <StatusPanel
            mailbox={mailbox}
            intake={
              settings.isPending
                ? { state: 'loading' }
                : settings.isError
                  ? { state: 'error' }
                  : { state: 'ready', on: settings.data.features.EmailIntake }
            }
            lastMail={messages.data?.[0]}
            lastMailState={messages.isPending ? 'loading' : messages.isError ? 'error' : 'ready'}
          />
        </div>

        <div className="min-w-0 space-y-4 @min-[1180px]:col-start-1 @min-[1180px]:row-start-1">
          {needsCode && tab !== "mails" ? (
            <p
              role="status"
              className="rounded-lg border border-status-info bg-status-info-soft px-3 py-2.5 text-sm font-semibold text-status-info"
            >
              Llegó un correo de confirmación de reenvío.{' '}
              <button
                type="button"
                className="underline underline-offset-4"
                onClick={() => setTab('mails')}
              >
                Ver código
              </button>
            </p>
          ) : null}
          <SetupTabs
            label="Casilla de correo"
            prefix={TAB_PREFIX}
            tabs={tabs}
            value={tab}
            onChange={setTab}
          />
          {panel(
            'mails',
            <MessagesPanel
              messages={messages.data}
              loading={messages.isPending}
              failed={messages.isError}
            />,
          )}
          {panel(
            "imap",
            <ImapPanel mailbox={mailbox} onDirtyChange={onImapDirty} />,
          )}
          {panel("forward", <ForwardPanel mailbox={mailbox} />)}
          {panel(
            "limits",
            <LimitsPanel
              mailbox={mailbox}
              onDirtyChange={onLimitsDirty}
              removeAction={phone ? removeButton : undefined}
            />,
          )}
        </div>
      </div>
      {dialog}
    </div>
  );
}
