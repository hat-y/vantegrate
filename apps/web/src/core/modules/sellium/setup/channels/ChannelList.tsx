'use client';

import React, { useMemo } from 'react';
import { Copy, FolderOpen, Trash2 } from 'lucide-react';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import StatusBadge from '@/core/components/ui/StatusBadge';
import { shortInstant } from '@/core/setup/components/emailMailboxes/shared';
import {
  SetupFilter,
  SetupList,
  SetupRowCard,
  SetupRowMenu,
  SetupSearch,
  setupRowLink,
} from '@/core/setup/components/ui';
import { useUrlParams, useUrlSort, writeUrl } from '@/core/setup/useUrlState';
import {
  CHANNEL_STATES,
  NO_SITE,
  channelState,
  chatSnippet,
  isWeb,
  isWhatsApp,
  responderLabel,
  siteAddress,
  typeLabel,
  type Channel,
  type ChannelState,
} from './model';
import { ChannelIcon } from './ChannelIcon';
import { useCopy } from './useCopy';
import { useSitesByLine } from './useSites';

type Actions = {
  canUseKeys: boolean;
  onOpen: (id: string) => void;
  onRemove: (channel: Channel) => void;
};

type Sites = ReturnType<typeof useSitesByLine>;

/** The number or the first site: what tells one channel from another. */
const address = (c: Channel, sites: Sites) =>
  isWeb(c) ? siteAddress(sites.get(c.id)?.sites ?? []) : (c.customerPhone ?? '');

/** What stands for the address while there is none. */
function noAddress(c: Channel, sites: Sites) {
  if (!isWeb(c)) return 'Sin conectar';
  const read = sites.get(c.id);
  if (read?.sites) return NO_SITE;
  return read?.failed ? 'No se pudo cargar el sitio' : 'Cargando…';
}
const lastText = (c: Channel) =>
  c.figures.lastCustomerMessageAt ? shortInstant(c.figures.lastCustomerMessageAt) : 'Nunca';

function Menu({ channel, sites, canUseKeys, onOpen, onRemove }: { channel: Channel; sites: Sites } & Actions) {
  const copy = useCopy();
  const web = isWeb(channel);
  return (
    <SetupRowMenu
      label={channel.displayName}
      items={[
        { label: 'Abrir', icon: FolderOpen, onSelect: () => onOpen(channel.id) },
        {
          label: web ? 'Copiar el código' : 'Copiar el número',
          icon: Copy,
          onSelect: () =>
            void copy(
              web ? chatSnippet(channel) : address(channel, sites),
              web ? 'Código copiado.' : 'Número copiado.',
            ),
          disabled: !address(channel, sites),
        },
        {
          label: 'Desconectar canal',
          icon: Trash2,
          onSelect: () => onRemove(channel),
          danger: true,
          disabled: !channel.isActive || (!web && (!canUseKeys || !isWhatsApp(channel))),
        },
      ]}
    />
  );
}

function Name({ channel, onOpen, className = '' }: { channel: Channel; onOpen: (id: string) => void; className?: string }) {
  return (
    <button
      type="button"
      aria-label={`Abrir canal ${channel.displayName}`}
      title={channel.displayName}
      onClick={() => onOpen(channel.id)}
      className={`${setupRowLink} min-w-11 ${className}`}
    >
      {channel.displayName}
    </button>
  );
}

function State({ channel }: { channel: Channel }) {
  const state = CHANNEL_STATES[channelState(channel)];
  return <StatusBadge status={state.status}>{state.label}</StatusBadge>;
}

function Note({ channel }: { channel: Channel }) {
  return channelState(channel) === 'rejected' ? (
    <p className="whitespace-normal text-xs text-status-danger">Meta rechazó la clave</p>
  ) : null;
}

const SORTERS: Record<string, (c: Channel) => string> = {
  name: (c) => c.displayName.toLowerCase(),
  last: (c) => c.figures.lastCustomerMessageAt ?? '',
};
/** The words of `?estado=` and `?orden=`. */
const STATE_WORDS: Record<string, ChannelState> = {
  'no-contesta': 'rejected',
  'sin-confirmar': 'unconfirmed',
  'falta-conectar': 'pending',
  funcionando: 'working',
  desconectado: 'off',
};
const SORT_WORDS = { canal: 'name', ultimo: 'last' } as const;
const STATE_ORDER = Object.keys(CHANNEL_STATES);

export function ChannelList({ channels, ...actions }: { channels: Channel[] } & Actions) {
  const { onOpen } = actions;
  const params = useUrlParams();
  const search = params.get('q') ?? '';
  const wanted = STATE_WORDS[params.get('estado') ?? ''];
  // A state no channel is in is not an option, so it filters nothing.
  const state = wanted && channels.some((c) => channelState(c) === wanted) ? wanted : '';
  const setState = (next: string) =>
    writeUrl({ estado: Object.keys(STATE_WORDS).find((word) => STATE_WORDS[word] === next) ?? null });
  const [sort, setSort] = useUrlSort(SORT_WORDS);
  const sites = useSitesByLine(channels.filter(isWeb).map((c) => c.id));
  const sortKey = sort?.key;
  const sortDirection = sort?.direction;

  const matches = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const found = channels.filter(
      (c) =>
        (!state || channelState(c) === state) &&
        (!needle || `${c.displayName} ${c.customerPhone ?? ''}`.toLowerCase().includes(needle)),
    );
    const rank = (c: Channel) => STATE_ORDER.indexOf(channelState(c));
    if (!sortKey) return found.sort((a, b) => rank(a) - rank(b));
    const by = SORTERS[sortKey]!;
    const sign = sortDirection === 'asc' ? 1 : -1;
    return found.sort((a, b) => sign * by(a).localeCompare(by(b), 'es'));
  }, [channels, search, state, sortKey, sortDirection]);

  const columns: DataTableColumn<Channel>[] = [
    {
      key: 'name',
      header: 'Canal',
      sortable: true,
      minWidth: 220,
      cell: (c) => (
        <div className="flex items-center gap-3">
          <ChannelIcon channel={c.channel} />
          {/* A site is longer than a number: its column does not squeeze it away. */}
          <div className={isWeb(c) ? 'min-w-48' : 'min-w-0'}>
            <Name channel={c} onOpen={onOpen} className="!text-primary" />
            <span title={address(c, sites)} className="block truncate text-text-muted">
              {address(c, sites) || noAddress(c, sites)}
            </span>
          </div>
        </div>
      ),
    },
    {
      key: 'type',
      header: 'Tipo',
      width: 110,
      cell: (c) => <span className="text-text-muted">{typeLabel(c)}</span>,
    },
    {
      key: 'responder',
      header: 'Quién contesta',
      width: 150,
      cell: (c) => <span className="text-text-muted">{responderLabel(c)}</span>,
    },
    {
      key: 'last',
      header: 'Último mensaje',
      sortable: true,
      width: 180,
      cell: (c) => <span className="text-text-muted">{lastText(c)}</span>,
    },
    {
      key: 'state',
      header: 'Estado',
      minWidth: 160,
      cell: (c) => (
        <div className="min-w-0 space-y-1">
          <State channel={c} />
          <Note channel={c} />
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Acciones',
      headerNode: <span className="sr-only">Acciones</span>,
      align: 'right',
      width: 76,
      cell: (c) => <Menu channel={c} sites={sites} {...actions} />,
    },
  ];

  return (
    <SetupList
      label="Canales"
      count={`${matches.length} de ${channels.length} canales`}
      filters={
        <>
          <SetupSearch
            id="channel-search"
            label="Buscar canales"
            placeholder="Buscar por nombre o número"
            value={search}
            onChange={(q) => writeUrl({ q })}
          />
          <SetupFilter
            id="channel-state"
            label="Estado"
            value={state}
            onChange={setState}
            options={[
              { value: '', label: 'Todos' },
              ...Object.entries(CHANNEL_STATES)
                .filter(([value]) => channels.some((c) => channelState(c) === value))
                .map(([value, s]) => ({ value, label: s.label })),
            ]}
          />
        </>
      }
    >
      <DataTable
        rows={matches}
        columns={columns}
        rowKey={(c) => c.id}
        ariaLabel="Canales"
        sort={sort}
        onSortChange={setSort}
        onRowClick={(c) => onOpen(c.id)}
        emptyTitle="Ningún canal coincide"
        emptyDescription="Probá con otra búsqueda u otro estado."
        renderMobileCard={(c) => (
          <SetupRowCard
            leading={<ChannelIcon channel={c.channel} />}
            title={<Name channel={c} onOpen={onOpen} />}
            lines={[
              [typeLabel(c), address(c, sites) || (isWeb(c) ? noAddress(c, sites) : '')].filter(Boolean).join(' · '),
              `${responderLabel(c)} · ${lastText(c)}`,
              <State key="state" channel={c} />,
            ]}
            aside={<Menu channel={c} sites={sites} {...actions} />}
          />
        )}
      />
    </SetupList>
  );
}
