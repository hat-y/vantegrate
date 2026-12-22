'use client';

import React, { useMemo, useState } from 'react';
import { Inbox } from 'lucide-react';
import type { EmailMessageDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn, type DataTableSort } from '@/core/components/ui/DataTable';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { CellText, SetupFilter, SetupList, SetupRowCard, SetupSearch, setupBtn } from '../ui';
import { LoadFailure } from '../ui/LoadFailure';
import {
  MAIL_OUTCOMES,
  discardedLine,
  formatInstant,
  outcomeOf,
  resultLine,
  shortInstant,
} from './shared';

export interface MailRow {
  message: EmailMessageDto;
  mailboxId: string;
  mailboxName: string;
}

const SHOWN_LIMIT = 50;

/** The result of a mail: a short badge and, under it, what the badge does not say. */
function Outcome({
  message,
  shown,
  onReveal,
}: {
  message: EmailMessageDto;
  shown: boolean;
  onReveal: () => void;
}) {
  const outcome = MAIL_OUTCOMES[outcomeOf(message)];
  const discarded = discardedLine(message);
  const obvious = message.result === 'created' && message.documentsCreated === 1;
  return (
    <div className="space-y-1 whitespace-normal">
      <StatusBadge status={outcome.status}>{outcome.label}</StatusBadge>
      {obvious ? null : <p className="text-xs text-text-muted">{resultLine(message)}</p>}
      {discarded ? <p className="text-xs text-status-warning">{discarded}</p> : null}
      {message.confirmationCode ? (
        <p>
          {shown ? (
            <span className="rounded-md border border-border-strong bg-surface-alt px-2 py-0.5 font-mono text-sm font-semibold tabular-nums text-text-main">
              {message.confirmationCode}
            </span>
          ) : (
            <button type="button" className={`${setupBtn} text-xs`} onClick={onReveal}>
              Ver código
            </button>
          )}
        </p>
      ) : null}
    </div>
  );
}

const SORTERS: Record<string, (row: MailRow) => string> = {
  from: (r) => r.message.from.toLowerCase(),
  mailbox: (r) => r.mailboxName.toLowerCase(),
  receivedAt: (r) => r.message.receivedAt,
};

/** Received mails as a table (cards on a phone). Rows come newest first. */
export function MailTable({ rows, withMailbox }: { rows: MailRow[]; withMailbox?: boolean }) {
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const [sort, setSort] = useState<DataTableSort | null>(null);
  const reveal = (id: string) => setShown((prev) => new Set(prev).add(id));

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const by = SORTERS[sort.key];
    const sign = sort.direction === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => sign * by(a).localeCompare(by(b), 'es'));
  }, [rows, sort]);

  const columns: DataTableColumn<MailRow>[] = [
    {
      key: 'from',
      header: 'De',
      sortable: true,
      minWidth: 180,
      cell: (r) => <CellText text={r.message.from} className="font-semibold text-primary" />,
    },
    {
      key: 'subject',
      header: 'Asunto',
      minWidth: 180,
      cell: (r) => <CellText text={r.message.subject || '(sin asunto)'} className="text-text-muted" />,
    },
    ...(withMailbox
      ? [
          {
            key: 'mailbox',
            header: 'Casilla',
            sortable: true,
            width: 150,
            cell: (r: MailRow) => <CellText text={r.mailboxName} className="text-text-muted" />,
          },
        ]
      : []),
    {
      key: 'receivedAt',
      header: 'Llegó',
      sortable: true,
      width: 130,
      cell: (r) => (
        <time
          dateTime={r.message.receivedAt}
          title={formatInstant(r.message.receivedAt)}
          className="whitespace-nowrap text-text-muted"
        >
          {shortInstant(r.message.receivedAt)}
        </time>
      ),
    },
    {
      key: 'result',
      header: 'Resultado',
      minWidth: 200,
      cell: (r) => (
        <Outcome message={r.message} shown={shown.has(r.message.id)} onReveal={() => reveal(r.message.id)} />
      ),
    },
  ];

  return (
    <DataTable
      rows={sorted}
      columns={columns}
      rowKey={(r) => r.message.id}
      ariaLabel="Últimos correos recibidos"
      sort={sort}
      onSortChange={setSort}
      emptyTitle="Ningún correo coincide"
      emptyDescription="Probá con otra búsqueda u otro filtro."
      renderMobileCard={(r) => (
        <SetupRowCard
          dense
          title={<span className="min-w-0 break-words">{r.message.from}</span>}
          lines={[
            r.message.subject || '(sin asunto)',
            <>
              {withMailbox ? `${r.mailboxName} · ` : ''}
              <time dateTime={r.message.receivedAt}>{shortInstant(r.message.receivedAt)}</time>
            </>,
            <Outcome
              key="outcome"
              message={r.message}
              shown={shown.has(r.message.id)}
              onReveal={() => reveal(r.message.id)}
            />,
          ]}
        />
      )}
    />
  );
}

/** The mails of one mailbox, with its own loading, failure and empty states. */
export function MessagesPanel({
  messages,
  loading,
  failed,
  onRetry,
}: {
  messages: EmailMessageDto[] | undefined;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  if (loading) return <p className="text-sm text-text-muted">Cargando correos…</p>;
  if (failed) {
    return <LoadFailure message="No se pudieron cargar los correos recibidos." onRetry={onRetry} />;
  }
  if (!messages || messages.length === 0) return <NoMail />;
  return <MailTable rows={messages.map((message) => ({ message, mailboxId: '', mailboxName: '' }))} />;
}

export function NoMail() {
  return (
    <div className="flex flex-col items-center gap-1 px-4 py-8 text-center text-text-muted">
      <Inbox className="mb-1 size-6" aria-hidden="true" />
      <p className="text-sm font-semibold text-text-main">Todavía no llegó ningún correo</p>
      <p className="max-w-[52ch] text-sm">
        Reenviá un correo con una factura a la dirección de la casilla. Si tu proveedor de correo
        pide confirmar el reenvío, el código aparece acá.
      </p>
    </div>
  );
}

/** «Últimos correos» of every mailbox, with its search and filters. */
export function RecentMail({
  rows,
  mailboxes,
  failed,
  onRetry,
}: {
  rows: MailRow[];
  mailboxes: ReadonlyArray<{ id: string; name: string }>;
  failed: boolean;
  onRetry: () => void;
}) {
  const [search, setSearch] = useState('');
  const [mailbox, setMailbox] = useState('');
  const [outcome, setOutcome] = useState('');
  const needle = search.trim().toLowerCase();
  const matches = rows.filter(
    (r) =>
      (!mailbox || r.mailboxId === mailbox) &&
      (!outcome || outcomeOf(r.message) === outcome) &&
      (!needle || `${r.message.from} ${r.message.subject}`.toLowerCase().includes(needle)),
  );
  const visible = matches.slice(0, SHOWN_LIMIT);

  return (
    <SetupList
      id="email-recent"
      title="Últimos correos"
      count={rows.length > 0 ? `${visible.length} de ${rows.length} correos` : undefined}
      filters={
        rows.length > 0 ? (
          <>
            <SetupSearch
              id="email-mail-search"
              label="Buscar correos"
              placeholder="Buscar por remitente o asunto"
              value={search}
              onChange={setSearch}
            />
            <SetupFilter
              id="email-mail-mailbox"
              className="sm:max-w-64 [&>select]:min-w-0"
              label="Casilla"
              value={mailbox}
              onChange={setMailbox}
              options={[
                { value: '', label: 'Todas' },
                ...mailboxes.map((m) => ({ value: m.id, label: m.name })),
              ]}
            />
            <SetupFilter
              id="email-mail-outcome"
              label="Resultado"
              value={outcome}
              onChange={setOutcome}
              options={[
                { value: '', label: 'Todos' },
                ...Object.entries(MAIL_OUTCOMES).map(([value, o]) => ({ value, label: o.label })),
              ]}
            />
          </>
        ) : undefined
      }
    >
      {failed ? (
        <div className="p-4">
          <LoadFailure message="No se pudieron cargar los correos recibidos." onRetry={onRetry} />
        </div>
      ) : null}
      {rows.length > 0 ? <MailTable rows={visible} withMailbox /> : failed ? null : <NoMail />}
    </SetupList>
  );
}
