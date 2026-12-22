'use client';

import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, ThumbsDown } from 'lucide-react';
import type { VantiosConversationListDto, VantiosConversationSummaryDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import {
  SetupFilter,
  SetupList,
  SetupPageHeader,
  SetupRowCard,
  SetupSearch,
  setupRowLink,
} from '@/core/setup/components/ui';
import { listAssignableUsers } from '@/core/setup/permissions/client';
import { userMessage } from '@/core/lib/errors/userError';
import { AdminApiError, CONVERSATIONS_KEY, vantiosAdmin, type ConversationFilters } from './adminClient';
import {
  appLabel,
  buenosAiresDay,
  formatCount,
  formatDayCell,
  formatSeconds,
  formatUsdMicro,
  type SortKey,
} from './conversationsFormat';
import { btn, btnPrimary } from './ui';

const PAGE_SIZE = 25;
const RANGES: ReadonlyArray<{ days: number; label: string }> = [
  { days: 30, label: 'Últimos 30 días' },
  { days: 7, label: 'Últimos 7 días' },
  { days: 2, label: 'Ayer y hoy' },
  { days: 1, label: 'Hoy' },
];
const APPS: ReadonlyArray<{ slug: string; label: string }> = [
  { slug: '', label: 'Todas' },
  { slug: 'arconte', label: 'Arconte' },
  { slug: 'sellium', label: 'Sellium' },
];

export interface Filters {
  q: string;
  persona: string;
  days: number;
  app: string;
  conError: boolean;
  marcadasNegativo: boolean;
  orden: SortKey;
  dir: 'asc' | 'desc';
  pagina: number;
}

export const INITIAL: Filters = {
  q: '',
  persona: '',
  days: 30,
  app: '',
  conError: false,
  marcadasNegativo: false,
  orden: 'fecha',
  dir: 'desc',
  pagina: 1,
};

function isDefault(f: Filters): boolean {
  return (
    !f.q && !f.persona && !f.app && !f.conError && !f.marcadasNegativo && f.days === INITIAL.days
  );
}

function toApi(f: Filters): ConversationFilters {
  return {
    q: f.q,
    persona: f.persona,
    desde: buenosAiresDay(new Date(), f.days - 1),
    app: f.app,
    conError: f.conError,
    marcadasNegativo: f.marcadasNegativo,
    orden: f.orden,
    dir: f.dir,
    pagina: f.pagina,
    porPagina: PAGE_SIZE,
  };
}

/** The two result filters as one choice; both can still be asked for together. */
const RESULTS = [
  { value: '', label: 'Todos', flags: { conError: false, marcadasNegativo: false } },
  { value: 'error', label: 'Con error', flags: { conError: true, marcadasNegativo: false } },
  { value: 'mala', label: 'Marcadas como malas', flags: { conError: false, marcadasNegativo: true } },
  { value: 'ambas', label: 'Con error y malas', flags: { conError: true, marcadasNegativo: true } },
];

const resultOf = (f: Filters) =>
  RESULTS.find((r) => r.flags.conError === f.conError && r.flags.marcadasNegativo === f.marcadasNegativo)!.value;

function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: 'bad' | 'warn' }) {
  const color = tone === 'bad' ? 'text-status-danger' : tone === 'warn' ? 'text-status-warning' : 'text-text-main';
  return (
    <div data-setup-box="" className="min-w-0 rounded-xl border border-border-subtle bg-surface p-4 sm:p-5">
      <div className="text-xs font-semibold text-text-muted">{label}</div>
      <div className={`font-display text-xl font-bold tabular-nums ${color}`}>{value}</div>
    </div>
  );
}

function StatePills({ row }: { row: VantiosConversationSummaryDto }) {
  const pills: React.ReactNode[] = [];
  if (row.errors > 0) {
    pills.push(
      <span
        key="err"
        className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-status-danger-soft px-2 py-1 text-xs font-semibold text-status-danger"
      >
        <AlertCircle size={12} aria-hidden="true" />
        Con error
      </span>,
    );
  }
  if (row.feedbackDown > 0) {
    pills.push(
      <span
        key="down"
        className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-status-warning-soft px-2 py-1 text-xs font-semibold text-status-warning"
      >
        <ThumbsDown size={12} aria-hidden="true" />
        Marcada como mala
      </span>,
    );
  }
  if (pills.length === 0) {
    pills.push(
      <span
        key="ok"
        className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-status-success-soft px-2 py-1 text-xs font-semibold text-status-success"
      >
        Bien
      </span>,
    );
  }
  return <div className="flex flex-wrap gap-1">{pills}</div>;
}

/** Eight columns fit a laptop only with plain headers. */
const HEAD = '!normal-case !tracking-normal [&_button]:!normal-case [&_button]:!tracking-normal';

export function ConversationsList({
  filters,
  onFilters,
  onOpen,
  lastOpened,
}: {
  filters: Filters;
  onFilters: (next: Filters) => void;
  onOpen: (id: string) => void;
  lastOpened: string | null;
}) {
  const [typed, setTyped] = useState(filters.q);
  const set = (patch: Partial<Filters>) => onFilters({ ...filters, pagina: 1, ...patch });
  const api = toApi(filters);
  const query = useQuery<VantiosConversationListDto>({
    queryKey: [...CONVERSATIONS_KEY, 'list', api],
    queryFn: () => vantiosAdmin.listConversations(api),
    retry: false,
    placeholderData: (previous) => previous,
  });
  const people = useQuery({ queryKey: [...CONVERSATIONS_KEY, 'people'], queryFn: listAssignableUsers, retry: false });

  useEffect(() => {
    const id = window.setTimeout(() => {
      if (typed.trim() !== filters.q) onFilters({ ...filters, q: typed.trim(), pagina: 1 });
    }, 300);
    return () => window.clearTimeout(id);
  }, [typed, filters, onFilters]);

  const sortBy = (key: SortKey) => {
    const text = key === 'persona' || key === 'titulo' || key === 'estado';
    onFilters(
      filters.orden === key
        ? { ...filters, dir: filters.dir === 'asc' ? 'desc' : 'asc', pagina: 1 }
        : { ...filters, orden: key, dir: text ? 'asc' : 'desc', pagina: 1 },
    );
  };

  const forbidden = query.error instanceof AdminApiError && query.error.status === 403;
  const data = query.data;
  const rows = data?.items ?? [];
  const totals = data?.totals;
  const total = totals?.conversations ?? 0;
  const from = rows.length ? (filters.pagina - 1) * PAGE_SIZE + 1 : 0;
  const to = (filters.pagina - 1) * PAGE_SIZE + rows.length;
  const clear = () => {
    setTyped('');
    onFilters(INITIAL);
  };

  const titleOf = (row: VantiosConversationSummaryDto) => (
    <button type="button" onClick={() => onOpen(row.id)} title={row.title ?? ''} className={setupRowLink}>
      {row.title || 'Sin título'}
    </button>
  );
  const columns: DataTableColumn<VantiosConversationSummaryDto>[] = [
    {
      key: 'titulo',
      header: 'Pregunta',
      minWidth: 160,
      headerClassName: HEAD,
      sortable: true,
      cell: (row) => (
        <>
          {titleOf(row)}
          {row.appSlug ? <span className="block text-xs text-text-muted">{appLabel(row.appSlug)}</span> : null}
        </>
      ),
    },
    {
      key: 'persona',
      header: 'Persona',
      width: 150,
      headerClassName: HEAD,
      sortable: true,
      cell: (row) => (
        <span className="block truncate" title={row.personName}>
          {row.personName}
        </span>
      ),
    },
    {
      key: 'fecha',
      header: 'Cuándo',
      width: 98,
      headerClassName: HEAD,
      sortable: true,
      cell: (row) => {
        const when = formatDayCell(row.createdAt);
        return (
          <>
            <b className="block font-semibold">{when.day}</b>
            <span className="block text-xs text-text-muted">{when.sub}</span>
          </>
        );
      },
    },
    {
      key: 'turnos',
      header: 'Turnos',
      width: 92,
      align: 'right',
      headerClassName: HEAD,
      sortable: true,
      cellClassName: 'tabular-nums',
      cell: (row) => row.turns,
    },
    {
      key: 'herramientas',
      header: 'Herramientas',
      width: 126,
      align: 'right',
      headerClassName: HEAD,
      sortable: true,
      cellClassName: 'tabular-nums',
      cell: (row) => <span className={row.toolCalls === 0 ? 'text-text-muted' : ''}>{row.toolCalls}</span>,
    },
    {
      key: 'costo',
      header: 'Costo',
      width: 100,
      align: 'right',
      headerClassName: HEAD,
      sortable: true,
      cellClassName: 'tabular-nums',
      cell: (row) => formatUsdMicro(row.costMicroUsd),
    },
    {
      key: 'latencia',
      header: 'Demora',
      width: 100,
      align: 'right',
      headerClassName: HEAD,
      sortable: true,
      cellClassName: 'tabular-nums',
      cell: (row) => (
        <span className={row.avgLatencyMs != null && row.avgLatencyMs > 10_000 ? 'font-bold text-status-danger' : ''}>
          {row.avgLatencyMs != null ? formatSeconds(row.avgLatencyMs) : '–'}
        </span>
      ),
    },
    {
      key: 'estado',
      header: 'Resultado',
      width: 180,
      headerClassName: HEAD,
      sortable: true,
      cellClassName: '!whitespace-normal',
      cell: (row) => <StatePills row={row} />,
    },
  ];

  return (
    <div className="space-y-5">
      <SetupPageHeader
        crumbs={[
          { label: 'Configuración', href: '/setup' },
          { label: 'VantiOS' },
          { label: 'Conversaciones' },
        ]}
        title="Conversaciones"
        description="Qué preguntaron y qué respondió. Abrir una queda registrado."
      />

      {forbidden ? (
        <p role="alert" data-setup-box="" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
          No tenés permiso para ver las conversaciones de VantiOS. Pedile a quien administre tu organización el
          permiso «Conversaciones» de VantiOS en Conjuntos de permisos.
        </p>
      ) : (
        <>
          <div data-setup-row="" className="grid grid-cols-2 gap-4 @[720px]/workspace:grid-cols-5" aria-live="polite">
            <Stat label="Conversaciones" value={totals ? formatCount(total) : '–'} />
            <Stat
              label="Con error"
              tone={totals && totals.withErrors > 0 ? 'bad' : undefined}
              value={
                totals ? (
                  <>
                    {formatCount(totals.withErrors)}{' '}
                    <small className="text-xs font-semibold text-text-muted">
                      {total ? `${Math.round((totals.withErrors / total) * 1000) / 10}`.replace('.', ',') : '0'}&nbsp;%
                    </small>
                  </>
                ) : (
                  '–'
                )
              }
            />
            <Stat
              label="Marcadas como malas"
              tone={totals && totals.markedDown > 0 ? 'warn' : undefined}
              value={totals ? formatCount(totals.markedDown) : '–'}
            />
            <Stat label="Costo" value={totals ? formatUsdMicro(totals.costMicroUsd) : '–'} />
            <Stat
              label="Demora promedio"
              value={totals?.avgLatencyMs != null ? formatSeconds(totals.avgLatencyMs) : '–'}
            />
          </div>

          <SetupList
            label="Conversaciones"
            filters={
              <>
                <SetupSearch
                  id="conv-q"
                  label="Buscar en el texto"
                  placeholder="Buscar en el texto"
                  value={typed}
                  onChange={setTyped}
                />
                <SetupFilter
                  id="conv-who"
                  label="Persona"
                  // A fixed width: the names arrive later and must not move the filters.
                  className="sm:[&_select]:w-44"
                  value={filters.persona}
                  onChange={(persona) => set({ persona })}
                  options={[
                    { value: '', label: 'Todas' },
                    ...(people.data ?? []).map((u) => ({ value: u.id, label: u.displayName || u.email })),
                  ]}
                />
                <SetupFilter
                  id="conv-range"
                  label="Rango de fechas"
                  value={String(filters.days)}
                  onChange={(days) => set({ days: Number(days) })}
                  options={RANGES.map((r) => ({ value: String(r.days), label: r.label }))}
                />
                <SetupFilter
                  id="conv-app"
                  label="App"
                  value={filters.app}
                  onChange={(app) => set({ app })}
                  options={APPS.map((a) => ({ value: a.slug, label: a.label }))}
                />
                <SetupFilter
                  id="conv-result"
                  label="Resultado"
                  value={resultOf(filters)}
                  onChange={(value) => set(RESULTS.find((r) => r.value === value)?.flags ?? {})}
                  options={RESULTS}
                />
                {!isDefault(filters) ? (
                  <button type="button" className={btn} onClick={clear}>
                    Limpiar filtros
                  </button>
                ) : null}
              </>
            }
          >
              {query.isPending ? (
                <p className="min-h-64 px-5 py-8 text-center text-sm text-text-muted">Cargando conversaciones…</p>
              ) : query.isError ? (
                <div className="px-5 py-8 text-center">
                  <p role="alert" className="text-sm text-status-danger">
                    {userMessage(query.error, 'No se pudieron cargar las conversaciones.')}
                  </p>
                  <button type="button" className={`${btnPrimary} mt-3`} onClick={() => void query.refetch()}>
                    Reintentar
                  </button>
                </div>
              ) : (
                <DataTable
                  rows={rows}
                  columns={columns}
                  rowKey={(row) => row.id}
                  ariaLabel="Conversaciones de VantiOS"
                  caption="Conversaciones de VantiOS. Ordená con los botones de los encabezados; abrí una con Enter."
                  sort={{ key: filters.orden, direction: filters.dir }}
                  // The server always sorts by something: the third click goes back to the first direction.
                  onSortChange={(next) => sortBy((next?.key as SortKey | undefined) ?? filters.orden)}
                  onRowClick={(row) => onOpen(row.id)}
                  rowClassName={(row) => (lastOpened === row.id ? 'bg-primary-soft' : '')}
                  emptyNode={
                    <div className="flex flex-col items-center gap-1 px-5 py-10 text-center text-sm text-text-muted">
                      <b className="text-text-main">No hay conversaciones con estos filtros</b>
                      <span>Probá con otro rango de fechas o sacá algún filtro.</span>
                      <button type="button" className={`${btn} mt-2`} onClick={clear}>
                        Limpiar filtros
                      </button>
                    </div>
                  }
                  renderMobileCard={(row) => {
                    const when = formatDayCell(row.createdAt);
                    return (
                      <SetupRowCard
                        title={titleOf(row)}
                        lines={[
                          `${row.personName} · ${when.day} · ${when.sub}`,
                          `${row.turns} ${row.turns === 1 ? 'turno' : 'turnos'} · ${row.toolCalls} ${row.toolCalls === 1 ? 'herramienta' : 'herramientas'} · ${formatUsdMicro(row.costMicroUsd)}`,
                          <StatePills key="state" row={row} />,
                        ]}
                      />
                    );
                  }}
                />
              )}
            <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle px-4 py-3 text-sm text-text-muted sm:px-5">
              <span role="status">
                {total ? `Mostrando ${from}–${to} de ${formatCount(total)} conversaciones` : 'Sin conversaciones'}
              </span>
              <span className="flex items-center gap-2">
                <button
                  type="button"
                  className={btn}
                  disabled={filters.pagina <= 1}
                  onClick={() => onFilters({ ...filters, pagina: filters.pagina - 1 })}
                >
                  Anterior
                </button>
                <button
                  type="button"
                  className={btn}
                  disabled={to >= total}
                  onClick={() => onFilters({ ...filters, pagina: filters.pagina + 1 })}
                >
                  Siguiente
                </button>
              </span>
            </footer>
          </SetupList>
        </>
      )}
    </div>
  );
}
