'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Mail, Trash2 } from 'lucide-react';
import type { EmailMailboxDto } from '@vantegrate/api-types';
import { BarList } from '@/core/components/ui/BarList';
import Modal from '@/core/components/ui/Modal';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { ARCONTE_SETTINGS_KEY } from '../../queryKeys';
import { arconteDocuments } from '@/core/modules/arconte/lib/client';
import { emailMessagesQueryKey, fetchEmailMessages } from '../../emailMailboxes/client';
import { SetupColumns, SetupPageHeader, SetupRow, SetupRows, setupBtn, SetupGroup, SetupValueRow } from '../ui';
import { LoadFailure } from '../ui/LoadFailure';
import { ForwardModal } from './ForwardPanel';
import { ImapModal } from './ImapPanel';
import { LimitsModal } from './LimitsPanel';
import { MessagesPanel, NoMail } from './MessagesPanel';
import { Address, AddressPanel } from './StatusPanel';
import {
  ARCONTE_CHANNELS_HREF,
  CHANNEL_PAGE_HREF,
  MAILBOX_STATES,
  formatMegabytes,
  mailboxState,
  monthStats,
  purposeLabel,
  briefInstant,
} from './shared';
import { MailboxSkeleton } from './Skeleton';

const RECENT = 3;

type Window = 'edit' | 'imap' | 'forward' | 'mails';

function readingLabel(mailbox: EmailMailboxDto) {
  const imap = mailbox.imap;
  if (imap?.enabled) return imap.lastError ? 'No conecta' : 'Configurado';
  return imap?.host ? 'Desactivada' : 'Sin configurar';
}

/** The page of one mailbox. Its settings are changed in windows. */
export function MailboxDetail({ mailbox, onRemove }: { mailbox: EmailMailboxDto; onRemove: () => void }) {
  const [open, setOpen] = useState<Window | null>(null);
  const close = () => setOpen(null);
  const messages = useQuery({
    queryKey: emailMessagesQueryKey(mailbox.id),
    queryFn: () => fetchEmailMessages(mailbox.id),
    retry: false,
  });
  const settings = useQuery({
    queryKey: ARCONTE_SETTINGS_KEY,
    queryFn: ({ signal }) => arconteDocuments.settings(signal),
    retry: false,
  });

  const loading = messages.isPending || settings.isPending;
  const state = loading ? null : MAILBOX_STATES[mailboxState(mailbox, messages.data)];
  const rows = (messages.data ?? []).map((message) => ({
    message,
    mailboxId: mailbox.id,
    mailboxName: mailbox.name,
  }));
  const needsCode = rows.some((r) => r.message.confirmationCode);
  const stats = messages.data ? monthStats(messages.data) : null;
  const intakeOn = settings.data?.features.EmailIntake;
  const intakeText = intakeOn === undefined ? 'Sin datos' : intakeOn ? 'Activado' : 'Apagado';

  return (
    <div className="space-y-5">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'Integraciones' },
          { label: 'Correo', href: CHANNEL_PAGE_HREF },
          { label: mailbox.name },
        ]}
        title={mailbox.name}
        badge={state ? <StatusBadge status={state.status}>{state.label}</StatusBadge> : undefined}
      />
      <AddressPanel mailbox={mailbox} />

      {loading ? (
        <MailboxSkeleton />
      ) : (
        <SetupColumns
          aside={
            <>
              <section
                aria-labelledby="h-email-latest"
                data-setup-box=""
                className="space-y-2 rounded-xl border border-border-subtle bg-surface p-4 sm:p-5"
              >
                <div className="flex items-center justify-between gap-3">
                  <h2 id="h-email-latest" className="font-display text-base font-semibold text-primary">
                    Últimos correos
                  </h2>
                  {rows.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setOpen('mails')}
                      className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline decoration-panel-accent decoration-2 underline-offset-4 sm:min-h-9"
                    >
                      Ver todos
                    </button>
                  ) : null}
                </div>
                {messages.isError ? (
                  <LoadFailure
                    message="No se pudieron cargar los correos recibidos."
                    onRetry={() => void messages.refetch()}
                  />
                ) : rows.length === 0 ? (
                  <NoMail />
                ) : (
                  <div className="[&_span.block]:truncate">
                    <SetupRows>
                      {rows.slice(0, RECENT).map(({ message }) => (
                        <SetupRow
                          key={message.id}
                          lead={
                            <span className="grid size-8 place-items-center rounded-lg bg-primary-soft text-primary">
                              <Mail className="size-4" aria-hidden="true" />
                            </span>
                          }
                          title={message.subject || '(sin asunto)'}
                          detail={message.from}
                          aside={briefInstant(message.receivedAt)}
                        />
                      ))}
                    </SetupRows>
                  </div>
                )}
              </section>
              {stats && rows.length > 0 ? (
                <section
                  aria-labelledby="h-email-month"
                  data-setup-box=""
                  className="space-y-4 rounded-xl border border-border-subtle bg-surface p-4 sm:p-5"
                >
                  <h2 id="h-email-month" className="font-display text-base font-semibold text-primary">
                    Qué pasó este mes
                  </h2>
                  <BarList
                    label="Qué pasó este mes"
                    layout="above"
                    bars={[
                      { key: 'in', label: 'Entraron a Arconte', value: stats.documents, amount: String(stats.documents) },
                      { key: 'empty', label: 'Sin adjuntos', value: stats.noAttachments, amount: String(stats.noAttachments) },
                      ...(stats.notTaken
                        ? [{ key: 'out', label: 'No entraron', value: stats.notTaken, amount: String(stats.notTaken) }]
                        : []),
                    ]}
                  />
                  {stats.partial ? (
                    <p className="text-sm text-text-muted">Cuenta solo los últimos correos recibidos.</p>
                  ) : null}
                </section>
              ) : null}
            </>
          }
        >
          {needsCode ? (
            <p
              role="status"
              className="rounded-lg border border-status-info bg-status-info-soft px-3 py-2 text-sm font-semibold text-status-info"
            >
              Llegó un correo de confirmación de reenvío.{' '}
              <button
                type="button"
                className="min-h-11 font-semibold underline underline-offset-4 sm:min-h-6"
                onClick={() => setOpen('mails')}
              >
                Ver el correo
              </button>
            </p>
          ) : null}
          <SetupGroup id="email-state" title="Estado" hint="Cómo están llegando los correos.">
            <SetupValueRow label="Ingreso a Arconte" href={ARCONTE_CHANNELS_HREF} ariaLabel={
              intakeOn === undefined
                ? 'Ingreso a Arconte. Cambiarlo en Arconte, Canales'
                : `Ingreso a Arconte: ${intakeOn ? 'activado' : 'apagado'}. Cambiarlo en Arconte, Canales`
            }>
              <StatusBadge
                className="shrink-0 whitespace-nowrap"
                status={intakeOn === undefined ? 'neutral' : intakeOn ? 'success' : 'warning'}
              >
                {intakeText}
              </StatusBadge>
              {intakeOn === false ? (
                <span className="text-xs">Los correos llegan, pero ningún adjunto entra a Arconte.</span>
              ) : null}
            </SetupValueRow>
            <SetupValueRow label="Cómo reenviar tus correos" onClick={() => setOpen('forward')}>
              Ver los pasos
            </SetupValueRow>
          </SetupGroup>
          <SetupGroup id="email-connection" title="Conexión y límites" hint="Cómo llegan y cuánto pesan.">
            <SetupValueRow label="Leer el correo directamente" onClick={() => setOpen('imap')}>
              {readingLabel(mailbox)}
            </SetupValueRow>
            <SetupValueRow label="Archivos por correo" onClick={() => setOpen('edit')}>
              Hasta {mailbox.maxAttachments}
            </SetupValueRow>
            <SetupValueRow label="Tamaño de cada archivo" onClick={() => setOpen('edit')}>
              Hasta {formatMegabytes(mailbox.maxAttachmentBytes)}
            </SetupValueRow>
          </SetupGroup>
          <SetupGroup id="email-data" title="Datos de la casilla" hint="Cómo se llama y de dónde viene el correo.">
            <SetupValueRow label="Nombre" onClick={() => setOpen('edit')}>
              {mailbox.name}
            </SetupValueRow>
            <SetupValueRow label="La casilla de tu empresa" onClick={() => setOpen('edit')}>
              {mailbox.ownAddress ? <Address value={mailbox.ownAddress} /> : 'Sin cargar'}
            </SetupValueRow>
            <SetupValueRow label="A dónde van los adjuntos" onClick={() => setOpen('edit')}>
              {purposeLabel(mailbox.purpose)}
            </SetupValueRow>
          </SetupGroup>
          <div className="space-y-2">
            <button
              type="button"
              className={`${setupBtn} text-status-danger hover:bg-status-danger-soft max-sm:w-full`}
              onClick={onRemove}
            >
              <Trash2 className="size-4" aria-hidden="true" />
              Eliminar casilla
            </button>
            <p className="text-sm text-text-muted">
              Se borra su lista de correos. Los documentos de Arconte se conservan.
            </p>
          </div>
        </SetupColumns>
      )}

      {open === 'edit' ? <LimitsModal mailbox={mailbox} onClose={close} /> : null}
      {open === 'imap' ? <ImapModal mailbox={mailbox} onClose={close} /> : null}
      {open === 'forward' ? <ForwardModal mailbox={mailbox} onClose={close} /> : null}
      {open === 'mails' ? (
        <Modal
          open
          onClose={close}
          size="lg"
          title="Últimos correos"
          description={`Lo que llegó a «${mailbox.name}» y qué pasó con cada correo.`}
          mobileSheet
          footer={
            <div className="flex justify-end">
              <button type="button" className={setupBtn} onClick={close}>
                Listo
              </button>
            </div>
          }
        >
          <MessagesPanel
            messages={messages.data}
            loading={messages.isPending}
            failed={messages.isError}
            onRetry={() => void messages.refetch()}
          />
        </Modal>
      ) : null}
    </div>
  );
}
