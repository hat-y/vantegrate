'use client';

import React, { useId, useMemo, useState } from 'react';
import Link from 'next/link';
import { Check, Copy, Inbox, Mail, Plus } from 'lucide-react';
import type { EmailMailboxDto, EmailMessageDto } from '@vantegrate/api-types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ConfirmDialog } from '@/core/components/ui/ConfirmDialog';
import Modal from '@/core/components/ui/Modal';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { useToast } from '@/core/components/ui/Toast';
import { arconteDocuments } from '@/core/modules/arconte/lib/client';
import {
  EMAIL_MAILBOXES_QUERY_KEY,
  EmailMailboxApiError,
  createEmailMailbox,
  deleteEmailMailbox,
  emailMessagesQueryKey,
  fetchEmailMailboxes,
  fetchEmailMessages,
  mailboxErrorMessage,
  updateEmailMailbox,
} from '../emailMailboxes/client';
import {
  SetupField,
  SetupPageHeader,
  SetupSection,
  SetupTabs,
  setupBtn,
  setupBtnPrimary,
  setupInput,
  setupPanelId,
  setupTabId,
} from './ui';

const KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,30}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIB = 1024 * 1024;
const TAB_PREFIX = 'email-mailbox';
const ARCONTE_CHANNELS_HREF = '/setup/arconte/canales';

/** Where the attachments of a mailbox go. Today only Arconte; the list grows with new destinations. */
const PURPOSES = [{ value: 'arconte', label: 'Arconte' }] as const;
const purposeLabel = (value: string) => PURPOSES.find((p) => p.value === value)?.label ?? value;

type TabId = 'mails' | 'forward' | 'limits';
const TABS: { id: TabId; label: string }[] = [
  { id: 'mails', label: 'Últimos correos' },
  { id: 'forward', label: 'Cómo reenviar' },
  { id: 'limits', label: 'Límites y dirección' },
];

const dateTimeFormat = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const formatInstant = (iso: string) => dateTimeFormat.format(new Date(iso));

/** Megabytes as shown to people: «4 MB», «0,5 MB». */
function formatMegabytes(bytes: number): string {
  const mb = bytes / MIB;
  return `${new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 }).format(mb)} MB`;
}

const REASON_COPY: Record<string, string> = {
  MODULE_NOT_LICENSED: 'Arconte no está habilitado para tu organización.',
  EMAIL_INTAKE_DISABLED: 'El ingreso por correo de Arconte está apagado.',
  NO_VALID_ATTACHMENTS: 'No traía adjuntos que se pudieran leer.',
  FORWARDING_CONFIRMATION: 'Confirmación de reenvío: no va a Arconte.',
};

const DISCARD_COPY: Record<string, string> = {
  ARCONTE_FILE_TYPE_NOT_SUPPORTED: 'tipo de archivo no admitido',
  ARCONTE_FILE_TOO_LARGE: 'archivo demasiado grande',
  ARCONTE_FILE_EMPTY: 'archivo vacío',
  EMAIL_TOO_MANY_ATTACHMENTS: 'superó el máximo de adjuntos',
};

function resultLine(m: EmailMessageDto): string {
  if (m.result === 'created') {
    const n = m.documentsCreated;
    return `${n} ${n === 1 ? 'documento enviado' : 'documentos enviados'} a Arconte`;
  }
  if (m.confirmationCode) return 'Confirmación de reenvío: no va a Arconte';
  return (m.reason && REASON_COPY[m.reason]) || 'No se tomó ningún adjunto';
}

function discardedLine(m: EmailMessageDto): string | null {
  if (m.discarded.length === 0) return null;
  const reasons = [...new Set(m.discarded.map((d) => DISCARD_COPY[d.code] ?? 'descartado'))];
  return `${m.discarded.length} ${m.discarded.length === 1 ? 'adjunto descartado' : 'adjuntos descartados'}: ${reasons.join(', ')}.`;
}

/**
 * Setup → Integraciones → Correo (design «02 Estado y pestañas»).
 *
 * Several mailboxes per organization; for the selected one: the status row (Arconte intake, alias,
 * last mail) and the tabs «Últimos correos», «Cómo reenviar» and «Límites y dirección».
 * Governed by `tool.email-mailbox:execute` in Conjuntos de permisos. No secret is stored here:
 * the own mailbox forwards its mail to the alias.
 */
export function EmailMailboxesPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<EmailMailboxDto | null>(null);
  const [tab, setTab] = useState<TabId>('mails');

  const query = useQuery({
    queryKey: EMAIL_MAILBOXES_QUERY_KEY,
    queryFn: fetchEmailMailboxes,
    retry: false,
  });

  const forbidden = query.error instanceof EmailMailboxApiError && query.error.status === 403;
  const mailboxes = useMemo(() => query.data?.mailboxes ?? [], [query.data]);
  const selected = mailboxes.find((m) => m.id === selectedId) ?? mailboxes[0] ?? null;

  const remove = useMutation({
    mutationFn: (id: string) => deleteEmailMailbox(id),
    onSuccess: (_res, id) => {
      queryClient.setQueryData(EMAIL_MAILBOXES_QUERY_KEY, (old: typeof query.data) =>
        old ? { ...old, mailboxes: old.mailboxes.filter((m) => m.id !== id) } : old,
      );
      setRemoving(null);
      setSelectedId(null);
      toast({ title: 'Casilla eliminada.', type: 'success' });
    },
    onError: (err: unknown) => {
      setRemoving(null);
      toast({ title: mailboxErrorMessage(err), type: 'error' });
    },
  });

  const canCreate = !query.isPending && !forbidden && !query.isError;

  return (
    <div className="space-y-6">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Integraciones' },
          { label: 'Correo' },
        ]}
        title="Correo"
        description="Cada casilla recibe correos con facturas y remitos y manda sus adjuntos a Arconte. Reenviá el correo de tu empresa a la dirección de la casilla."
        actions={
          canCreate && mailboxes.length > 0 ? (
            <button type="button" className={setupBtnPrimary} onClick={() => setCreating(true)}>
              <Plus className="size-4" aria-hidden="true" />
              Nueva casilla
            </button>
          ) : undefined
        }
      />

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
      ) : selected === null ? (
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
          <button type="button" className={`${setupBtnPrimary} mt-4`} onClick={() => setCreating(true)}>
            <Plus className="size-4" aria-hidden="true" />
            Nueva casilla
          </button>
        </section>
      ) : (
        <>
          <MailboxPicker
            mailboxes={mailboxes}
            selectedId={selected.id}
            onSelect={(id) => setSelectedId(id)}
          />
          <MailboxDetail
            key={selected.id}
            mailbox={selected}
            tab={tab}
            onTab={setTab}
            onRemove={() => setRemoving(selected)}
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
            setSelectedId(created.id);
            setCreating(false);
            toast({ title: 'Casilla creada.', type: 'success' });
          }}
        />
      ) : null}

      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing && !remove.isPending) remove.mutate(removing.id);
        }}
        title="Eliminar casilla"
        description="Se elimina la casilla y su lista de correos recibidos."
        message={`Se elimina la casilla «${removing?.name ?? ''}» y su lista de correos. Los documentos que ya entraron a Arconte se conservan. Esta acción no se puede deshacer.`}
        confirmLabel="Eliminar"
        cancelLabel="Cancelar"
        destructive
      />
    </div>
  );
}

function MailboxPicker({
  mailboxes,
  selectedId,
  onSelect,
}: {
  mailboxes: EmailMailboxDto[];
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div role="group" aria-label="Casillas de correo" className="flex flex-wrap gap-2">
      {mailboxes.map((m) => {
        const active = m.id === selectedId;
        return (
          <button
            key={m.id}
            type="button"
            aria-pressed={active}
            onClick={() => onSelect(m.id)}
            className={`flex min-h-11 min-w-48 flex-col items-start rounded-xl border px-3.5 py-2 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-0 ${
              active
                ? 'border-primary bg-primary-soft'
                : 'border-border-subtle bg-surface hover:border-border-strong'
            }`}
          >
            <span className="text-sm font-bold text-text-main">{m.name}</span>
            <span className="text-xs text-text-muted">
              {m.key} · {purposeLabel(m.purpose)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function MailboxDetail({
  mailbox,
  tab,
  onTab,
  onRemove,
}: {
  mailbox: EmailMailboxDto;
  tab: TabId;
  onTab: (t: TabId) => void;
  onRemove: () => void;
}) {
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
  const lastMail = messages.data?.[0];
  const needsCode = (messages.data ?? []).some((m) => m.confirmationCode);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-3">
        <StatusCard title="Ingreso a Arconte">
          {settings.isPending ? (
            <p className="text-sm text-text-muted">Comprobando…</p>
          ) : settings.isError ? (
            <p className="text-sm text-text-muted">No se pudo comprobar el estado.</p>
          ) : settings.data.features.EmailIntake ? (
            <StatusBadge status="success">Activado</StatusBadge>
          ) : (
            <>
              <StatusBadge status="warning">Apagado</StatusBadge>
              <p className="mt-2 text-xs text-text-muted">
                Mientras esté apagado, los correos llegan pero ningún adjunto entra a Arconte.
              </p>
            </>
          )}
          <Link
            href={ARCONTE_CHANNELS_HREF}
            className="mt-2 inline-block text-xs font-semibold text-primary underline underline-offset-4"
          >
            Configurar en Arconte
          </Link>
        </StatusCard>

        <StatusCard title="Dirección de la casilla">
          {mailbox.aliasAddress ? (
            <AliasRow address={mailbox.aliasAddress} />
          ) : (
            <p className="text-sm text-text-muted">
              Todavía no hay una dirección disponible. Pedile al equipo de la plataforma que la
              habilite.
            </p>
          )}
        </StatusCard>

        <StatusCard title="Último correo">
          {messages.isPending ? (
            <p className="text-sm text-text-muted">Cargando…</p>
          ) : messages.isError ? (
            <p className="text-sm text-text-muted">No se pudo cargar.</p>
          ) : lastMail ? (
            <>
              <p className="text-sm font-semibold text-text-main">
                {formatInstant(lastMail.receivedAt)}
              </p>
              <p className="mt-1 truncate text-xs text-text-muted" title={lastMail.from}>
                {lastMail.from}
              </p>
            </>
          ) : (
            <p className="text-sm text-text-muted">Todavía no llegó ningún correo.</p>
          )}
        </StatusCard>
      </div>

      {needsCode && tab !== 'mails' ? (
        <p
          role="status"
          className="rounded-lg border border-status-info bg-status-info-soft px-3 py-2.5 text-sm font-semibold text-status-info"
        >
          Llegó un correo de confirmación de reenvío.{' '}
          <button type="button" className="underline underline-offset-4" onClick={() => onTab('mails')}>
            Ver código
          </button>
        </p>
      ) : null}

      <SetupTabs
        label="Casilla de correo"
        prefix={TAB_PREFIX}
        tabs={TABS}
        value={tab}
        onChange={onTab}
      />
      <div
        role="tabpanel"
        id={setupPanelId(TAB_PREFIX, tab)}
        aria-labelledby={setupTabId(TAB_PREFIX, tab)}
      >
        {tab === 'mails' ? (
          <MessagesPanel messages={messages.data} loading={messages.isPending} failed={messages.isError} />
        ) : tab === 'forward' ? (
          <ForwardPanel mailbox={mailbox} />
        ) : (
          <LimitsPanel mailbox={mailbox} onRemove={onRemove} />
        )}
      </div>
    </div>
  );
}

function StatusCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl border border-border-subtle bg-surface p-4">
      <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-text-muted">{title}</h2>
      {children}
    </section>
  );
}

function AliasRow({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  const { toast } = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ title: 'No se pudo copiar. Seleccioná la dirección y copiala a mano.', type: 'error' });
    }
  };
  return (
    <div className="flex items-center gap-2 rounded-lg border border-border-strong bg-surface-alt py-1.5 pl-3 pr-1.5">
      <span className="min-w-0 flex-1 break-all text-sm font-semibold text-text-main">{address}</span>
      <button type="button" className={`${setupBtn} shrink-0`} onClick={() => void copy()}>
        {copied ? (
          <Check className="size-4" aria-hidden="true" />
        ) : (
          <Copy className="size-4" aria-hidden="true" />
        )}
        {copied ? 'Copiada' : 'Copiar'}
      </button>
    </div>
  );
}

function MessagesPanel({
  messages,
  loading,
  failed,
}: {
  messages: EmailMessageDto[] | undefined;
  loading: boolean;
  failed: boolean;
}) {
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  if (loading) return <p className="text-sm text-text-muted">Cargando correos…</p>;
  if (failed) {
    return (
      <p role="alert" className="text-sm text-status-danger">
        No se pudieron cargar los correos recibidos.
      </p>
    );
  }
  if (!messages || messages.length === 0) {
    return (
      <div className="flex flex-col items-center gap-1 rounded-lg border border-dashed border-border-strong bg-background px-4 py-8 text-center text-text-muted">
        <Inbox className="mb-1 size-6" aria-hidden="true" />
        <p className="text-sm font-semibold text-text-main">Todavía no llegó ningún correo</p>
        <p className="max-w-[52ch] text-sm">
          Reenviá un correo con una factura a la dirección de la casilla. Si tu proveedor de
          correo pide confirmar el reenvío, el código aparece acá.
        </p>
      </div>
    );
  }
  return (
    <ul aria-label="Últimos correos recibidos" className="divide-y divide-border-subtle rounded-xl border border-border-subtle bg-surface">
      {messages.map((m) => {
        const discarded = discardedLine(m);
        const open = shown.has(m.id);
        return (
          <li key={m.id} className="flex flex-col gap-1 px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <p className="min-w-0 truncate text-sm font-semibold text-text-main" title={m.subject}>
                {m.subject || '(sin asunto)'}
              </p>
              <time dateTime={m.receivedAt} className="shrink-0 text-xs text-text-muted">
                {formatInstant(m.receivedAt)}
              </time>
            </div>
            <p className="truncate text-xs text-text-muted" title={m.from}>
              {m.from}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={m.result === 'created' ? 'success' : m.confirmationCode ? 'info' : 'neutral'}>
                {resultLine(m)}
              </StatusBadge>
              {discarded ? <span className="text-xs text-status-warning">{discarded}</span> : null}
              {m.confirmationCode ? (
                open ? (
                  <span className="rounded-md border border-border-strong bg-surface-alt px-2 py-0.5 font-mono text-sm font-semibold tabular-nums text-text-main">
                    {m.confirmationCode}
                  </span>
                ) : (
                  <button
                    type="button"
                    className={`${setupBtn} min-h-8 px-2.5 py-1 text-xs`}
                    onClick={() => setShown(new Set(shown).add(m.id))}
                  >
                    Ver código
                  </button>
                )
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function ForwardPanel({ mailbox }: { mailbox: EmailMailboxDto }) {
  const alias = mailbox.aliasAddress;
  return (
    <SetupSection
      id="email-forward"
      title="Cómo reenviar tus correos"
      hint="Tu casilla sigue siendo tuya: configurás el reenvío automático y nosotros solo recibimos lo que reenvíes. No hace falta compartir ninguna contraseña."
    >
      <ol className="space-y-3 text-sm text-text-main">
        <li>
          <b>1. Copiá la dirección de la casilla.</b>
          <p className="text-text-muted">
            {alias ? <span className="font-semibold text-text-main">{alias}</span> : 'Todavía no hay una dirección disponible.'}
          </p>
        </li>
        <li>
          <b>2. Activá el reenvío en tu correo.</b>
          <p className="text-text-muted">
            En Gmail: Configuración, «Reenvío y correo POP/IMAP», «Añadir una dirección de reenvío».
            En Outlook: Configuración, Correo, «Reenvío». Podés reenviar todo o crear un filtro que
            reenvíe solo los correos con facturas.
          </p>
        </li>
        <li>
          <b>3. Confirmá el reenvío.</b>
          <p className="text-text-muted">
            Gmail y Outlook mandan un correo de confirmación con un código. Llega a esta casilla y lo
            ves en la pestaña «Últimos correos», con el botón «Ver código».
          </p>
        </li>
        <li>
          <b>4. Probalo.</b>
          <p className="text-text-muted">
            Mandá un correo con una factura en PDF o imagen. Debería aparecer en «Últimos correos» y,
            si el ingreso a Arconte está activado, en la Mesa de entrada con origen «Correo».
          </p>
        </li>
      </ol>
    </SetupSection>
  );
}

/** A limit typed by a person: a whole number between 1 and the platform ceiling. */
function limitError(raw: string, ceiling: number, whole: boolean): string | undefined {
  const n = Number(raw.replace(',', '.'));
  if (raw.trim() === '' || !Number.isFinite(n)) return 'Ingresá un número.';
  if (whole && !Number.isInteger(n)) return 'Tiene que ser un número entero.';
  if (n < (whole ? 1 : 0.01) || n > ceiling) {
    const min = whole ? '1' : '0,01';
    return `Tiene que estar entre ${min} y ${new Intl.NumberFormat('es-AR').format(ceiling)} (el techo de la plataforma).`;
  }
  return undefined;
}

function LimitsPanel({ mailbox, onRemove }: { mailbox: EmailMailboxDto; onRemove: () => void }) {
  const formId = useId();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const ceilingMb = mailbox.platformMaxAttachmentBytes / MIB;
  const [name, setName] = useState(mailbox.name);
  const [purpose, setPurpose] = useState(mailbox.purpose);
  const [ownAddress, setOwnAddress] = useState(mailbox.ownAddress ?? '');
  const [maxAttachments, setMaxAttachments] = useState(String(mailbox.maxAttachments));
  const [maxMb, setMaxMb] = useState(String(mailbox.maxAttachmentBytes / MIB).replace('.', ','));
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [showErrors, setShowErrors] = useState(false);
  const [pending, setPending] = useState(false);

  const errors = {
    name: name.trim() ? undefined : 'El nombre es obligatorio.',
    ownAddress:
      ownAddress.trim() && !EMAIL_PATTERN.test(ownAddress.trim())
        ? 'No es una dirección de correo válida.'
        : undefined,
    maxAttachments: limitError(maxAttachments, mailbox.platformMaxAttachments, true),
    maxAttachmentBytes: limitError(maxMb, ceilingMb, false),
  };
  const err = (field: keyof typeof errors) =>
    (showErrors ? errors[field] : undefined) ?? serverErrors[`/${field}`];

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    setServerErrors({});
    if (Object.values(errors).some(Boolean)) {
      setShowErrors(true);
      return;
    }
    setPending(true);
    try {
      const saved = await updateEmailMailbox(mailbox.id, {
        name: name.trim(),
        purpose,
        ...(ownAddress.trim() ? { ownAddress: ownAddress.trim() } : {}),
        maxAttachments: Number(maxAttachments),
        maxAttachmentBytes: Math.round(Number(maxMb.replace(',', '.')) * MIB),
      });
      queryClient.setQueryData(
        EMAIL_MAILBOXES_QUERY_KEY,
        (old: { mailboxes: EmailMailboxDto[] } | undefined) =>
          old ? { ...old, mailboxes: old.mailboxes.map((m) => (m.id === saved.id ? saved : m)) } : old,
      );
      toast({ title: 'Cambios guardados.', type: 'success' });
    } catch (e) {
      if (e instanceof EmailMailboxApiError && e.fields.length > 0) {
        setServerErrors(Object.fromEntries(e.fields.map((f) => [f.pointer, f.detail])));
      } else {
        toast({ title: mailboxErrorMessage(e), type: 'error' });
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <SetupSection
      id="email-limits"
      title="Límites y dirección"
      hint="Los límites protegen la lectura de Arconte: lo que supere el máximo se descarta y queda anotado en «Últimos correos»."
    >
      <form onSubmit={submit} noValidate className="space-y-4" aria-label="Límites y dirección de la casilla">
        <div className="grid gap-4 sm:grid-cols-2">
          <SetupField id={`${formId}-name`} label="Nombre" error={err('name')}>
            {(aria) => (
              <input
                {...aria}
                type="text"
                maxLength={80}
                value={name}
                disabled={pending}
                onChange={(e) => setName(e.target.value)}
                className={setupInput}
              />
            )}
          </SetupField>
          <SetupField id={`${formId}-purpose`} label="Destino">
            {(aria) => (
              <select
                {...aria}
                value={purpose}
                disabled={pending}
                onChange={(e) => setPurpose(e.target.value)}
                className={setupInput}
              >
                {PURPOSES.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            )}
          </SetupField>
        </div>

        <SetupField
          id={`${formId}-own`}
          label="Tu dirección de correo (opcional)"
          hint="La casilla de tu empresa desde la que reenviás. Si la completás, los correos que lleguen a ella también entran acá."
          error={err('ownAddress')}
        >
          {(aria) => (
            <input
              {...aria}
              type="email"
              autoComplete="off"
              maxLength={254}
              value={ownAddress}
              disabled={pending}
              placeholder="facturas@tuempresa.com"
              onChange={(e) => setOwnAddress(e.target.value)}
              className={setupInput}
            />
          )}
        </SetupField>

        <div className="grid gap-4 sm:grid-cols-2">
          <SetupField
            id={`${formId}-count`}
            label="Adjuntos por correo"
            hint={`Máximo de la plataforma: ${mailbox.platformMaxAttachments}.`}
            error={err('maxAttachments')}
          >
            {(aria) => (
              <input
                {...aria}
                type="text"
                inputMode="numeric"
                value={maxAttachments}
                disabled={pending}
                onChange={(e) => setMaxAttachments(e.target.value)}
                className={`${setupInput} tabular-nums`}
              />
            )}
          </SetupField>
          <SetupField
            id={`${formId}-size`}
            label="Tamaño por adjunto (MB)"
            hint={`Máximo de la plataforma: ${formatMegabytes(mailbox.platformMaxAttachmentBytes)}.`}
            error={err('maxAttachmentBytes')}
          >
            {(aria) => (
              <input
                {...aria}
                type="text"
                inputMode="decimal"
                value={maxMb}
                disabled={pending}
                onChange={(e) => setMaxMb(e.target.value)}
                className={`${setupInput} tabular-nums`}
              />
            )}
          </SetupField>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-4">
          <button type="submit" className={setupBtnPrimary} disabled={pending} aria-busy={pending}>
            {pending ? 'Guardando…' : 'Guardar cambios'}
          </button>
          <button
            type="button"
            className={`${setupBtn} ml-auto text-status-danger hover:bg-status-danger-soft`}
            onClick={onRemove}
            disabled={pending}
          >
            Eliminar casilla
          </button>
        </div>
      </form>
    </SetupSection>
  );
}

function CreateMailboxModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (created: EmailMailboxDto) => void;
}) {
  const formId = useId();
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [keyEdited, setKeyEdited] = useState(false);
  const [purpose, setPurpose] = useState<string>(PURPOSES[0].value);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);

  const keyFrom = (value: string) =>
    value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 31);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const cleanName = name.trim();
    const next: Record<string, string> = {};
    if (!cleanName) next['/name'] = 'El nombre es obligatorio.';
    if (!KEY_PATTERN.test(key)) {
      next['/key'] = 'Usá minúsculas, números o guiones (hasta 31 caracteres).';
    }
    setFieldErrors(next);
    setError(null);
    if (Object.keys(next).length > 0) return;
    setPending(true);
    try {
      onCreated(await createEmailMailbox({ key, name: cleanName, purpose }));
    } catch (e) {
      if (e instanceof EmailMailboxApiError && e.fields.length > 0) {
        setFieldErrors(Object.fromEntries(e.fields.map((f) => [f.pointer, f.detail])));
      } else {
        setError(mailboxErrorMessage(e));
      }
      setPending(false);
    }
  };

  return (
    <Modal
      open
      onClose={pending ? () => {} : onClose}
      title="Nueva casilla"
      description="Una casilla tiene su propia dirección, su destino y sus límites."
      size="sm"
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
          <button type="button" className={setupBtn} onClick={onClose} disabled={pending}>
            Cancelar
          </button>
          <button type="submit" form={formId} className={setupBtnPrimary} disabled={pending} aria-busy={pending}>
            {pending ? 'Creando…' : 'Crear casilla'}
          </button>
        </div>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-4 py-1">
        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-status-danger/25 bg-status-danger-soft p-3 text-sm font-medium text-status-danger"
          >
            {error}
          </div>
        ) : null}
        <SetupField id={`${formId}-name`} label="Nombre" error={fieldErrors['/name']}>
          {(aria) => (
            <input
              {...aria}
              type="text"
              autoComplete="off"
              maxLength={80}
              value={name}
              disabled={pending}
              placeholder="Ej.: Facturas de proveedores"
              onChange={(e) => {
                setName(e.target.value);
                if (!keyEdited) setKey(keyFrom(e.target.value));
              }}
              className={setupInput}
            />
          )}
        </SetupField>
        <SetupField
          id={`${formId}-key`}
          label="Clave"
          hint="Forma parte de la dirección de la casilla y no se puede cambiar. Minúsculas, números y guiones."
          error={fieldErrors['/key']}
        >
          {(aria) => (
            <input
              {...aria}
              type="text"
              autoComplete="off"
              spellCheck={false}
              maxLength={31}
              value={key}
              disabled={pending}
              placeholder="facturas"
              onChange={(e) => {
                setKey(e.target.value);
                setKeyEdited(true);
              }}
              className={`${setupInput} font-mono text-xs`}
            />
          )}
        </SetupField>
        <SetupField id={`${formId}-purpose`} label="Destino" error={fieldErrors['/purpose']}>
          {(aria) => (
            <select
              {...aria}
              value={purpose}
              disabled={pending}
              onChange={(e) => setPurpose(e.target.value)}
              className={setupInput}
            >
              {PURPOSES.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          )}
        </SetupField>
      </form>
    </Modal>
  );
}
