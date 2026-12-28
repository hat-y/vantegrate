'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Inbox, MessageSquare } from 'lucide-react';
import type { ChannelMessageDto } from '@vantegrate/api-types';
import { BarList } from '@/core/components/ui/BarList';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import Modal from '@/core/components/ui/Modal';
import { briefInstant, shortInstant } from '@/core/setup/components/emailMailboxes/shared';
import { CellText, SetupRow, SetupRowCard, SetupRows, setupBtn } from '@/core/setup/components/ui';
import { LoadFailure } from '@/core/setup/components/ui/LoadFailure';
import { CHANNEL_MESSAGES_MAX, channelMessagesQueryKey, fetchChannelMessages } from '@/core/setup/channels/client';
import type { Channel } from './model';

const RECENT = 3;

const answered = (m: ChannelMessageDto) =>
  m.answeredBy === 'assistant' ? 'El asistente' : m.answeredBy === 'person' ? 'Una persona' : 'Sin respuesta';

const COLUMNS: DataTableColumn<ChannelMessageDto>[] = [
  { key: 'from', header: 'De', minWidth: 150, cell: (m) => <CellText text={m.sender} className="font-semibold text-primary" /> },
  { key: 'text', header: 'Mensaje', minWidth: 200, cell: (m) => <CellText text={m.text} className="text-text-muted" /> },
  { key: 'at', header: 'Llegó', width: 130, cell: (m) => <span className="whitespace-nowrap text-text-muted">{shortInstant(m.at)}</span> },
  { key: 'answered', header: 'Contestó', width: 130, cell: (m) => <span className="text-text-muted">{answered(m)}</span> },
];

function Note({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="flex flex-col items-center gap-1 px-4 py-8 text-center text-text-muted">
      <Inbox className="mb-1 size-6" aria-hidden="true" />
      <p className="text-sm font-semibold text-text-main">{title}</p>
      <p className="max-w-[52ch] text-sm">{detail}</p>
    </div>
  );
}

/** The right column of a channel: its latest messages and what happened this month. */
export function MessagesAside({ channel, canRead }: { channel: Channel; canRead: boolean }) {
  const [all, setAll] = useState(false);
  // Without the console's permission the texts are not even asked for.
  const query = useQuery({
    queryKey: channelMessagesQueryKey(channel.id),
    queryFn: () => fetchChannelMessages(channel.id),
    retry: false,
    enabled: canRead,
  });
  const messages = query.data ?? [];
  const month = channel.figures;
  const bars = [
    { key: 'assistant', label: 'Contestó el asistente', value: month.answeredByAssistant },
    { key: 'people', label: 'Contestó una persona', value: month.answeredByPerson },
    ...(month.unanswered ? [{ key: 'none', label: 'Sin respuesta', value: month.unanswered }] : []),
  ].map((bar) => ({ ...bar, amount: String(bar.value) }));

  return (
    <>
      <section
        aria-labelledby="h-channel-latest"
        data-setup-box=""
        className="space-y-2 rounded-xl border border-border-subtle bg-surface p-4 sm:p-5"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id="h-channel-latest" className="font-display text-base font-semibold text-primary">
            Últimos mensajes
          </h2>
          {messages.length > 0 ? (
            <button
              type="button"
              onClick={() => setAll(true)}
              className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline decoration-panel-accent decoration-2 underline-offset-4 sm:min-h-9"
            >
              Ver todos
            </button>
          ) : null}
        </div>
        {!canRead ? (
          <Note title="No podés ver los mensajes" detail="Para verlos necesitás acceso a la consola de chat." />
        ) : query.isPending ? (
          <div aria-busy="true" className="h-40 animate-pulse rounded-lg bg-surface-alt">
            <span className="sr-only">Cargando mensajes…</span>
          </div>
        ) : query.isError ? (
          <LoadFailure message="No se pudieron cargar los mensajes." onRetry={() => void query.refetch()} />
        ) : messages.length === 0 ? (
          <Note
            title="Todavía no llegó ningún mensaje"
            detail="Cuando un cliente te escriba por este canal, aparece acá."
          />
        ) : (
          <div className="[&_span.block]:truncate">
            <SetupRows>
              {messages.slice(0, RECENT).map((m) => (
                <SetupRow
                  key={m.id}
                  lead={
                    <span className="grid size-8 place-items-center rounded-lg bg-primary-soft text-primary">
                      <MessageSquare className="size-4" aria-hidden="true" />
                    </span>
                  }
                  title={m.text}
                  detail={m.sender}
                  aside={briefInstant(m.at)}
                />
              ))}
            </SetupRows>
          </div>
        )}
      </section>
      {month.conversationsThisMonth > 0 ? (
        <section
          aria-labelledby="h-channel-month"
          data-setup-box=""
          className="space-y-4 rounded-xl border border-border-subtle bg-surface p-4 sm:p-5"
        >
          <h2 id="h-channel-month" className="font-display text-base font-semibold text-primary">
            Qué pasó este mes
          </h2>
          <BarList label="Qué pasó este mes" layout="above" bars={bars} />
        </section>
      ) : null}
      {all ? (
        <Modal
          open
          onClose={() => setAll(false)}
          size="lg"
          title="Últimos mensajes"
          description={`Los más recientes de «${channel.displayName}», hasta ${CHANNEL_MESSAGES_MAX}, y quién contestó.`}
          mobileSheet
          footer={
            <div className="flex justify-end">
              <button type="button" className={setupBtn} onClick={() => setAll(false)}>
                Listo
              </button>
            </div>
          }
        >
          <DataTable
            rows={messages}
            columns={COLUMNS}
            rowKey={(m) => m.id}
            ariaLabel="Últimos mensajes recibidos"
            renderMobileCard={(m) => (
              <SetupRowCard
                dense
                title={<span className="min-w-0 break-words">{m.sender}</span>}
                lines={[m.text, `${shortInstant(m.at)} · ${answered(m)}`]}
              />
            )}
          />
        </Modal>
      ) : null}
    </>
  );
}
