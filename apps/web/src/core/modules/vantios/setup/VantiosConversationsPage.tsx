'use client';

import { userMessage } from '@/core/lib/errors/userError';
import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, Search, ThumbsDown } from 'lucide-react';
import type { VantiosConversationListDto, VantiosConversationSummaryDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { SetupPageHeader, SetupRowCard, setupRowLink } from '@/core/setup/components/ui';
import { listAssignableUsers } from '@/core/setup/permissions/client';
import { AdminApiError, CONVERSATIONS_KEY, vantiosAdmin, type ConversationFilters } from './adminClient';
import { ConversationDetail } from './ConversationDetail';
import {
  appLabel,
  buenosAiresDay,
  formatCount,
  formatDayCell,
  formatSeconds,
  formatUsdMicro,
  type SortKey,
} from './conversationsFormat';
import { btn, btnPrimary, inputClass } from './ui';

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

interface Filters {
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

const INITIAL: Filters = {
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

const SORT_LABELS: Record<SortKey, string> = {
  fecha: 'fecha',
  persona: 'persona',
  titulo: 'título',
  turnos: 'turnos',
  herramientas: 'herramientas',
  costo: 'costo',
  latencia: 'latencia',
  estado: 'estado',
};

const NAV_EVENT = 'vantios-conversations-nav';

/** The conversation open in the address bar (`?c=<id>`), so Back and a shared link both work. */
function idFromLocation(): string | null {
  return new URLSearchParams(window.location.search).get('c');
}

function subscribeToLocation(notify: () => void): () => void {
  window.addEventListener('popstate', notify);
  window.addEventListener(NAV_EVENT, notify);
  return () => {
    window.removeEventListener('popstate', notify);
    window.removeEventListener(NAV_EVENT, notify);
  };
}

/**
 * Setup › VantiOS › Conversaciones (T29, S27, artboard 05). State 1 is the table of every
 * conversation with its filters; state 2 is one conversation as the chat the person saw next to
 * what happened behind it. The page needs the grant `tool.vantios-conversations:execute`; the
 * server audits every opening.
 */
export function VantiosConversationsPage() {
  // The address bar is the source of truth for the open conversation (null on the server).
  const openId = useSyncExternalStore(subscribeToLocation, idFromLocation, () => null);
  const [filters, setFilters] = useState<Filters>(INITIAL);
  const cameFromList = useRef(false);

  const open = useCallback((id: string) => {
    cameFromList.current = true;
    window.history.pushState({}, '', `${window.location.pathname}?c=${encodeURIComponent(id)}`);
    window.dispatchEvent(new Event(NAV_EVENT));
  }, []);

  const close = useCallback(() => {
    if (cameFromList.current) {
      cameFromList.current = false;
      window.history.back();
      return;
    }
    window.history.replaceState({}, '', window.location.pathname);
    window.dispatchEvent(new Event(NAV_EVENT));
  }, []);

  return (
    <>
      <div hidden={openId !== null}>
        <ConversationsList filters={filters} onFilters={setFilters} onOpen={open} lastOpened={openId} />
      </div>
      {openId ? <ConversationDetail key={openId} id={openId} onBack={close} /> : null}
    </>
  );
}

function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: 'bad' | 'warn' }) {
  const color = tone === 'bad' ? 'text-status-danger' : tone === 'warn' ? 'text-status-warning' : 'text-text-main';
  return (
    <div className="min-w-0 rounded-xl border border-border-subtle bg-surface px-3.5 py-2.5">
      <div className="text-xs font-medium tracking-wide text-text-muted">{label}</div>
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
        className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-status-danger-soft px-2 py-0.5 text-xs font-semibold text-status-danger"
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
        className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-status-warning-soft px-2 py-0.5 text-xs font-semibold text-status-warning"
      >
        <ThumbsDown size={12} aria-hidden="true" />
        Marcada
      </span>,
    );
  }
  if (pills.length === 0) {
    pills.push(
      <span
        key="ok"
        className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-status-success-soft px-2 py-0.5 text-xs font-semibold text-status-success"
      >
        OK
      </span>,
    );
  }
  return <div className="flex flex-wrap gap-1">{pills}</div>;
}

/** Eight columns fit a laptop only with plain headers. */
const HEAD = '!normal-case !tracking-normal [&_button]:!normal-case [&_button]:!tracking-normal';

const toggleClass = (on: boolean, tone: 'bad' | 'warn') =>
  `inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 text-sm sm:min-h-9 font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
    on
      ? tone === 'bad'
        ? 'border-status-danger bg-status-danger-soft text-status-danger'
        : 'border-status-warning bg-status-warning-soft text-status-warning'
      : 'border-border-subtle bg-surface text-text-main hover:bg-surface-alt'
  }`;

function ConversationsList({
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

  /** Ascending, descending, then the default order again (newest first). */
  const sortBy = (key: SortKey) => {
    const next: Pick<Filters, 'orden' | 'dir'> =
      filters.orden !== key
        ? { orden: key, dir: 'asc' }
        : filters.dir === 'asc'
          ? { orden: key, dir: 'desc' }
          : key === INITIAL.orden
            ? { orden: key, dir: 'asc' }
            : { orden: INITIAL.orden, dir: INITIAL.dir };
    onFilters({ ...filters, ...next, pagina: 1 });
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
      key: 'fecha',
      header: 'Fecha',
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
      key: 'titulo',
      header: 'Conversación',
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
      key: 'turnos',
      header: 'Turnos',
      width: 100,
      align: 'right',
      headerClassName: HEAD,
      sortable: true,
      cellClassName: 'tabular-nums',
      cell: (row) => row.turns,
    },
    {
      key: 'herramientas',
      header: 'Herramientas',
      width: 138,
      align: 'right',
      headerClassName: HEAD,
      sortable: true,
      cellClassName: 'tabular-nums',
      cell: (row) => <span className={row.toolCalls === 0 ? 'text-text-muted' : ''}>{row.toolCalls}</span>,
    },
    {
      key: 'costo',
      header: 'Costo',
      width: 108,
      align: 'right',
      headerClassName: HEAD,
      sortable: true,
      cellClassName: 'tabular-nums',
      cell: (row) => formatUsdMicro(row.costMicroUsd),
    },
    {
      key: 'latencia',
      header: 'Latencia',
      width: 110,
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
      header: 'Estado',
      width: 92,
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
        description="Lo que las personas de tu organización le preguntaron a VantiOS y cómo respondió, para encontrar qué falló. Cada vez que abrís una conversación queda registrado."
      />

      {forbidden ? (
        <p role="alert" className="rounded-xl border border-border-subtle bg-surface p-5 text-sm text-text-main">
          No tenés permiso para ver las conversaciones de VantiOS. Pedile a quien administre tu organización el
          permiso «Conversaciones» de VantiOS en Conjuntos de permisos.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5" aria-live="polite">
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
              label="Marcadas 👎"
              tone={totals && totals.markedDown > 0 ? 'warn' : undefined}
              value={totals ? formatCount(totals.markedDown) : '–'}
            />
            <Stat label="Costo" value={totals ? formatUsdMicro(totals.costMicroUsd) : '–'} />
            <Stat
              label="Latencia promedio"
              value={totals?.avgLatencyMs != null ? formatSeconds(totals.avgLatencyMs) : '–'}
            />
          </div>

          <form
            role="search"
            aria-label="Filtrar conversaciones"
            onSubmit={(event) => event.preventDefault()}
            className="flex flex-wrap items-end gap-3 rounded-xl border border-border-subtle bg-surface p-5"
          >
            <div className="min-w-48 flex-1 space-y-1">
              <label htmlFor="conv-q" className="block text-sm font-semibold text-text-main">
                Buscar en el texto
              </label>
              <div className="relative">
                <Search
                  size={16}
                  aria-hidden="true"
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted"
                />
                <input
                  id="conv-q"
                  type="search"
                  data-search="list"
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                  placeholder="Pregunta, respuesta o herramienta…"
                  className={`${inputClass} pl-8`}
                />
              </div>
            </div>
            <div className="w-44 space-y-1">
              <label htmlFor="conv-who" className="block text-sm font-semibold text-text-main">
                Persona
              </label>
              <select
                id="conv-who"
                className={inputClass}
                value={filters.persona}
                onChange={(event) => set({ persona: event.target.value })}
              >
                <option value="">Todas</option>
                {(people.data ?? []).map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.displayName || u.email}
                  </option>
                ))}
              </select>
            </div>
            <div className="w-44 space-y-1">
              <label htmlFor="conv-range" className="block text-sm font-semibold text-text-main">
                Rango de fechas
              </label>
              <select
                id="conv-range"
                className={inputClass}
                value={filters.days}
                onChange={(event) => set({ days: Number(event.target.value) })}
              >
                {RANGES.map((r) => (
                  <option key={r.days} value={r.days}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <span id="conv-app" className="block text-sm font-semibold text-text-main">
                App
              </span>
              <div role="group" aria-labelledby="conv-app" className="inline-flex overflow-hidden rounded-lg border border-border-subtle">
                {APPS.map((a) => (
                  <button
                    key={a.slug}
                    type="button"
                    aria-pressed={filters.app === a.slug}
                    onClick={() => set({ app: a.slug })}
                    className={`min-h-11 border-r border-border-subtle px-3 text-sm sm:min-h-9 font-semibold last:border-r-0 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary ${
                      filters.app === a.slug ? 'bg-primary text-white' : 'bg-surface text-text-muted hover:bg-surface-alt'
                    }`}
                  >
                    {a.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1">
              <span id="conv-only" className="block text-sm font-semibold text-text-main">
                Solo
              </span>
              <div role="group" aria-labelledby="conv-only" className="flex gap-2">
                <button
                  type="button"
                  aria-pressed={filters.conError}
                  onClick={() => set({ conError: !filters.conError })}
                  className={toggleClass(filters.conError, 'bad')}
                >
                  <AlertCircle size={14} aria-hidden="true" />
                  Con error
                </button>
                <button
                  type="button"
                  aria-pressed={filters.marcadasNegativo}
                  onClick={() => set({ marcadasNegativo: !filters.marcadasNegativo })}
                  className={toggleClass(filters.marcadasNegativo, 'warn')}
                >
                  <ThumbsDown size={14} aria-hidden="true" />
                  Marcadas 👎
                </button>
              </div>
            </div>
          </form>

          <section aria-labelledby="conv-h" className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
            <header className="flex items-start justify-between gap-3 px-5 pt-5">
              <div>
                <h2 id="conv-h" className="font-display text-xl font-semibold text-text-main">
                  Conversaciones
                </h2>
                <p className="mt-1 text-sm text-text-muted" aria-live="polite">
                  {totals
                    ? `${formatCount(total)} ${total === 1 ? 'conversación' : 'conversaciones'} · ordenadas por ${SORT_LABELS[filters.orden]} (${filters.dir === 'asc' ? 'de menor a mayor' : 'de mayor a menor'})`
                    : 'Cargando…'}
                </p>
              </div>
              {!isDefault(filters) ? (
                <button type="button" className={btn} onClick={clear}>
                  Limpiar filtros
                </button>
              ) : null}
            </header>
            <div className="mt-4 border-t border-border-subtle">
              {query.isPending ? (
                <p className="px-5 py-8 text-center text-sm text-text-muted">Cargando conversaciones…</p>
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
                  // The third click reports no sort: the column is the current one.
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
                        ]}
                        aside={<StatePills row={row} />}
                      />
                    );
                  }}
                />
              )}
            </div>
            <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle px-5 py-3 text-sm text-text-muted">
              <span>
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
          </section>
        </>
      )}
    </div>
  );
}
