'use client';

import React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowUpRight, Pencil, Trash2 } from 'lucide-react';
import type { EmailMailboxDto, ExternalCredentialDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { useUrlParams, useUrlSort, writeUrl } from '../../useUrlState';
import { SetupFilter, SetupList, SetupRowCard, setupRowLink, SetupRowMenu, SetupSearch } from '../ui';
import {
  credentialHref,
  CredentialIcon,
  credentialState,
  CredentialState,
  credentialType,
  isChannelManaged,
  usedBy,
} from './shared';

const STATE_OPTIONS = [
  { value: 'all', label: 'Todas' },
  { value: 'ok', label: 'Comprobadas' },
  { value: 'unchecked', label: 'Sin comprobar' },
] as const;

/** The words of `?estado=`. */
const STATE_WORDS: Record<string, string> = { comprobadas: 'ok', 'sin-comprobar': 'unchecked' };
const SORT_WORDS = { nombre: 'label' } as const;

const normalize = (value: string) =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function NameLink({ credential }: { credential: ExternalCredentialDto }) {
  return (
    <Link href={credentialHref(credential.provider)} className={`${setupRowLink} max-sm:whitespace-normal`} title={credential.label}>
      {credential.label}
    </Link>
  );
}

export function CredentialList({
  credentials,
  mailboxesOf,
  onEdit,
  onRemove,
}: {
  credentials: ExternalCredentialDto[];
  mailboxesOf: (c: ExternalCredentialDto) => EmailMailboxDto[];
  onEdit: (c: ExternalCredentialDto) => void;
  onRemove: (c: ExternalCredentialDto) => void;
}) {
  const router = useRouter();
  const params = useUrlParams();
  const search = params.get('q') ?? '';
  const state = STATE_WORDS[params.get('estado') ?? ''] ?? 'all';
  const setSearch = (q: string) => writeUrl({ q });
  const setState = (next: string) =>
    writeUrl({ estado: Object.keys(STATE_WORDS).find((word) => STATE_WORDS[word] === next) ?? null });
  const [sort, setSort] = useUrlSort(SORT_WORDS);

  const needle = normalize(search.trim());
  const rows = credentials.filter(
    (c) => normalize(c.label).includes(needle) && (state === 'all' || credentialState(c).id === state),
  );
  if (sort) {
    const sign = sort.direction === 'asc' ? 1 : -1;
    rows.sort((a, b) => sign * a.label.localeCompare(b.label, 'es'));
  }

  const usage = (c: ExternalCredentialDto) => usedBy(c, mailboxesOf(c));

  const menu = (c: ExternalCredentialDto) =>
    isChannelManaged(c) ? null : (
      <SetupRowMenu
        label={c.label}
        items={[
          { label: 'Abrir', icon: ArrowUpRight, onSelect: () => router.push(credentialHref(c.provider)) },
          { label: 'Editar', icon: Pencil, onSelect: () => onEdit(c) },
          { label: 'Quitar', icon: Trash2, danger: true, onSelect: () => onRemove(c) },
        ]}
      />
    );

  const columns: DataTableColumn<ExternalCredentialDto>[] = [
    {
      key: 'label',
      header: 'Nombre',
      minWidth: 280,
      sortable: true,
      cell: (c) => (
        <div className="flex items-center gap-3">
          <CredentialIcon />
          <div className="min-w-0">
            <NameLink credential={c} />
          </div>
        </div>
      ),
    },
    {
      key: 'type',
      header: 'Tipo',
      minWidth: 160,
      cell: (c) => <span className="text-sm text-text-muted">{credentialType(c)}</span>,
    },
    {
      key: 'usage',
      header: 'La usa',
      minWidth: 140,
      cell: (c) => (
        <span className="block truncate text-sm text-text-muted" title={usage(c) ?? undefined}>
          {usage(c) ?? '—'}
        </span>
      ),
    },
    { key: 'state', header: 'Estado', width: 150, cell: (c) => <CredentialState credential={c} /> },
    {
      key: 'actions',
      header: 'Acciones',
      headerNode: <span className="sr-only">Acciones</span>,
      align: 'right',
      width: 80,
      cell: menu,
    },
  ];

  return (
    <SetupList
      label="Credenciales externas"
      filters={
        <>
          <SetupSearch id="credential-search" placeholder="Buscar una credencial" value={search} onChange={setSearch} />
          <SetupFilter id="credential-state" label="Estado" value={state} options={STATE_OPTIONS} onChange={setState} />
        </>
      }
      count={`${rows.length} de ${credentials.length} ${credentials.length === 1 ? 'credencial' : 'credenciales'}`}
    >
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(c) => c.provider}
        ariaLabel="Credenciales externas"
        sort={sort}
        onSortChange={setSort}
        emptyTitle="No hay credenciales con ese filtro"
        renderMobileCard={(c) => (
          <SetupRowCard
            leading={<CredentialIcon />}
            title={<NameLink credential={c} />}
            lines={[[credentialType(c), usage(c)].filter(Boolean).join(' · '), <CredentialState key="state" credential={c} />]}
            aside={menu(c)}
          />
        )}
      />
    </SetupList>
  );
}
