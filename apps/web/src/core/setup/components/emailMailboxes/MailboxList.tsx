'use client';

import React, { useMemo } from 'react';
import { Copy, FolderOpen, Trash2 } from 'lucide-react';
import type { EmailMailboxDto, EmailMessageDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { useUrlParams, useUrlSort, writeUrl } from '../../useUrlState';
import StatusBadge from '@/core/components/ui/StatusBadge';
import {
  CellText,
  SetupBoxRow,
  SetupFilter,
  SetupList,
  SetupRowCard,
  SetupRowMenu,
  SetupSearch,
  setupRowLink,
} from '../ui';
import {
  MAILBOX_STATES,
  imapListNote,
  mailboxState,
  monthStats,
  purposeLabel,
  shortInstant,
  stateRank,
  type MailboxState,
} from './shared';
import { Address, useCopyAddress } from './StatusPanel';

/** Up to this many mailboxes are shown as cards; more are shown as a table. */
const CARDS_LIMIT = 3;

export interface MailboxEntry {
  mailbox: EmailMailboxDto;
  /** Newest first; `undefined` when they could not be loaded. */
  messages: EmailMessageDto[] | undefined;
}

interface Row extends MailboxEntry {
  state: MailboxState;
  documents: number | null;
  documentsText: string;
  lastText: string;
}

function rowOf({ mailbox, messages }: MailboxEntry): Row {
  const stats = messages ? monthStats(messages) : null;
  return {
    mailbox,
    messages,
    state: mailboxState(mailbox, messages),
    documents: stats ? stats.documents : null,
    documentsText: stats ? `${stats.documents}${stats.partial ? '+' : ''}` : '—',
    lastText: !messages ? '—' : messages[0] ? shortInstant(messages[0].receivedAt) : 'Nunca',
  };
}

type Actions = { onOpen: (key: string) => void; onRemove: (mailbox: EmailMailboxDto) => void };

function Menu({ mailbox, onOpen, onRemove }: { mailbox: EmailMailboxDto } & Actions) {
  const copy = useCopyAddress();
  const address = mailbox.aliasAddress;
  return (
    <SetupRowMenu
      label={mailbox.name}
      items={[
        { label: 'Abrir', icon: FolderOpen, onSelect: () => onOpen(mailbox.key) },
        {
          label: 'Copiar la dirección',
          icon: Copy,
          onSelect: () => {
            if (address) void copy(address);
          },
          disabled: !address,
        },
        { label: 'Eliminar casilla', icon: Trash2, onSelect: () => onRemove(mailbox), danger: true },
      ]}
    />
  );
}

function Name({ mailbox, onOpen, className = '' }: { mailbox: EmailMailboxDto; onOpen: (key: string) => void; className?: string }) {
  return (
    <button
      type="button"
      aria-label={`Abrir casilla ${mailbox.name}`}
      title={mailbox.name}
      onClick={() => onOpen(mailbox.key)}
      className={`${setupRowLink} min-w-11 ${className}`}
    >
      {mailbox.name}
    </button>
  );
}

function State({ row }: { row: Row }) {
  const state = MAILBOX_STATES[row.state];
  return <StatusBadge status={state.status}>{state.label}</StatusBadge>;
}

function ReadingNote({ mailbox }: { mailbox: EmailMailboxDto }) {
  const note = imapListNote(mailbox);
  return note ? (
    <p
      className={`whitespace-normal text-xs ${mailbox.imap?.lastError ? 'text-status-danger' : 'text-text-muted'}`}
    >
      {note}
    </p>
  ) : null;
}

function Cards({ rows, onOpen, onRemove }: { rows: Row[] } & Actions) {
  return (
    <section aria-labelledby="h-email-mailboxes" className="space-y-3">
      <h2 id="h-email-mailboxes" className="font-display text-base font-semibold text-primary">
        Casillas
      </h2>
      <SetupBoxRow>
        {rows.map((row) => (
          <article
            key={row.mailbox.id}
            data-setup-box=""
            onClick={(event) => {
              if (!(event.target as HTMLElement).closest('button,a,[role=menu]')) onOpen(row.mailbox.key);
            }}
            className="flex min-w-0 cursor-pointer flex-col gap-4 rounded-xl border border-border-subtle bg-surface p-4 sm:p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="font-display text-xl font-bold">
                  <Name mailbox={row.mailbox} onOpen={onOpen} className="!font-bold !text-primary" />
                </h3>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <State row={row} />
                <Menu mailbox={row.mailbox} onOpen={onOpen} onRemove={onRemove} />
              </div>
            </div>
                <p className="-mt-3 text-sm text-text-muted [overflow-wrap:anywhere]">
                  {row.mailbox.aliasAddress ? (
                    <>
                      Reenviá a <Address value={row.mailbox.aliasAddress} />
                    </>
                  ) : (
                    'Sin dirección para reenviar'
                  )}
                </p>
            <ReadingNote mailbox={row.mailbox} />
            <dl className="mt-auto grid grid-cols-2 gap-4 border-t border-border-subtle pt-4">
              <div className="flex min-w-0 flex-col-reverse gap-1">
                <dt className="text-sm text-text-muted">
                  {row.documents === 1 ? 'documento este mes' : 'documentos este mes'}
                </dt>
                <dd className="text-xl font-bold tabular-nums text-text-main">{row.documentsText}</dd>
              </div>
              <div className="flex min-w-0 flex-col-reverse gap-1">
                <dt className="text-sm text-text-muted">último correo</dt>
                <dd className="text-xl font-bold tabular-nums text-text-main">{row.lastText}</dd>
              </div>
            </dl>
          </article>
        ))}
      </SetupBoxRow>
    </section>
  );
}

const SORTERS: Record<string, (row: Row) => string | number> = {
  name: (r) => r.mailbox.name.toLowerCase(),
  month: (r) => r.documents ?? -1,
  last: (r) => r.messages?.[0]?.receivedAt ?? '',
};

/** The words of `?estado=` and `?orden=`. */
const STATE_WORDS: Record<string, MailboxState> = {
  'no-conecta': 'failing',
  'falta-confirmar': 'confirm',
  'sin-direccion': 'noaddress',
  recibiendo: 'receiving',
  'sin-correos': 'waiting',
  'sin-datos': 'unknown',
};
const SORT_WORDS = { casilla: 'name', mes: 'month', ultimo: 'last' } as const;

function Table({ rows, onOpen, onRemove }: { rows: Row[] } & Actions) {
  const params = useUrlParams();
  const search = params.get('q') ?? '';
  const wanted = STATE_WORDS[params.get('estado') ?? ''];
  // A state no mailbox is in is not an option, so it filters nothing.
  const state = wanted && rows.some((r) => r.state === wanted) ? wanted : '';
  const setSearch = (q: string) => writeUrl({ q });
  const setState = (next: string) =>
    writeUrl({ estado: Object.keys(STATE_WORDS).find((word) => STATE_WORDS[word] === next) ?? null });
  const [sort, setSort] = useUrlSort(SORT_WORDS);
  const sortKey = sort?.key;
  const sortDirection = sort?.direction;

  const matches = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const found = rows.filter(
      (r) =>
        (!state || r.state === state) &&
        (!needle ||
          `${r.mailbox.name} ${r.mailbox.aliasAddress ?? ''} ${r.mailbox.ownAddress ?? ''}`
            .toLowerCase()
            .includes(needle)),
    );
    if (!sortKey) return found.sort((a, b) => stateRank(a.state) - stateRank(b.state));
    const by = SORTERS[sortKey];
    const sign = sortDirection === 'asc' ? 1 : -1;
    return found.sort((a, b) => sign * (by(a) < by(b) ? -1 : by(a) > by(b) ? 1 : 0));
  }, [rows, search, state, sortKey, sortDirection]);

  const columns: DataTableColumn<Row>[] = [
    {
      key: 'name',
      header: 'Casilla',
      sortable: true,
      minWidth: 240,
      cell: (r) => (
        <div className="min-w-0">
          <Name mailbox={r.mailbox} onOpen={onOpen} className="!text-primary" />
          {r.mailbox.aliasAddress ? (
            <span title={`Dirección para reenviar: ${r.mailbox.aliasAddress}`} className="block truncate text-text-muted">
              {r.mailbox.aliasAddress}
            </span>
          ) : (
            <CellText text="Sin dirección" className="text-text-muted" />
          )}
        </div>
      ),
    },
    {
      key: 'purpose',
      header: 'Va a',
      width: 100,
      cell: (r) => <span className="text-text-muted">{purposeLabel(r.mailbox.purpose)}</span>,
    },
    {
      key: 'month',
      header: 'Este mes',
      sortable: true,
      width: 120,
      cell: (r) => <span className="tabular-nums text-text-muted">{r.documentsText}</span>,
    },
    {
      key: 'last',
      header: 'Último correo',
      sortable: true,
      width: 160,
      cell: (r) => <span className="text-text-muted">{r.lastText}</span>,
    },
    {
      key: 'state',
      header: 'Estado',
      minWidth: 180,
      cell: (r) => (
        <div className="min-w-0 space-y-1">
          <State row={r} />
          <ReadingNote mailbox={r.mailbox} />
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Acciones',
      headerNode: <span className="sr-only">Acciones</span>,
      align: 'right',
      width: 76,
      cell: (r) => <Menu mailbox={r.mailbox} onOpen={onOpen} onRemove={onRemove} />,
    },
  ];

  return (
    <SetupList
      label="Casillas"
      count={`${matches.length} de ${rows.length} casillas`}
      filters={
        <>
          <SetupSearch
            id="email-mailbox-search"
            label="Buscar casillas"
            placeholder="Buscar por nombre o dirección"
            value={search}
            onChange={setSearch}
          />
          <SetupFilter
            id="email-mailbox-state"
            label="Estado"
            value={state}
            onChange={setState}
            options={[
              { value: '', label: 'Todos' },
              ...Object.entries(MAILBOX_STATES)
                .filter(([value]) => rows.some((r) => r.state === value))
                .map(([value, s]) => ({ value, label: s.label })),
            ]}
          />
        </>
      }
    >
      <DataTable
        rows={matches}
        columns={columns}
        rowKey={(r) => r.mailbox.id}
        ariaLabel="Casillas de correo"
        sort={sort}
        onSortChange={setSort}
        onRowClick={(r) => onOpen(r.mailbox.key)}
        emptyTitle="Ninguna casilla coincide"
        emptyDescription="Probá con otra búsqueda u otro estado."
        renderMobileCard={(r) => (
          <SetupRowCard
            title={<Name mailbox={r.mailbox} onOpen={onOpen} />}
            lines={[
              `${r.documentsText} este mes · ${r.lastText}`,
              imapListNote(r.mailbox) ? <ReadingNote key="note" mailbox={r.mailbox} /> : null,
            ]}
            aside={
              <div className="flex items-center gap-2">
                <State row={r} />
                <Menu mailbox={r.mailbox} onOpen={onOpen} onRemove={onRemove} />
              </div>
            }
          />
        )}
      />
    </SetupList>
  );
}

export function MailboxList({ entries, ...actions }: { entries: MailboxEntry[] } & Actions) {
  const rows = entries.map(rowOf);
  return rows.length <= CARDS_LIMIT ? <Cards rows={rows} {...actions} /> : <Table rows={rows} {...actions} />;
}
