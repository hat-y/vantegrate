'use client';

import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, Search, ThumbsDown } from 'lucide-react';
import type { VantiosConversationListDto, VantiosConversationSummaryDto } from '@vantegrate/api-types';
import { SetupPageHeader } from '@/core/setup/components/ui';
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
  initials,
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

/** A figure of a row on a phone, with its column name before it. */
const PHONE_FACT = 'max-md:order-4 max-md:p-0 max-md:before:mr-1 max-md:before:text-text-muted max-md:before:content-[attr(data-label)]';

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

  const th = (key: SortKey, label: string, right = false) => (
    <th
      scope="col"
      aria-sort={filters.orden === key ? (filters.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
      className={`whitespace-nowrap border-b border-border-subtle px-2 py-2 text-xs font-medium tracking-wide text-text-muted ${right ? 'text-right' : 'text-left'}`}
    >
      <button
        type="button"
        onClick={() => sortBy(key)}
        className={`inline-flex items-center gap-1 rounded px-1 hover:bg-border-subtle hover:text-text-main focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary ${right ? 'flex-row-reverse' : ''} ${filters.orden === key ? 'font-bold text-primary' : ''}`}
      >
        {label}
        <span aria-hidden="true" className="w-2.5 text-[10px]">
          {filters.orden === key ? (filters.dir === 'asc' ? '▲' : '▼') : ''}
        </span>
      </button>
    </th>
  );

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
          permiso «VantiOS · Conversaciones» en Conjuntos de permisos.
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
            <div className="relative mt-3 overflow-x-auto">
              <table className="w-full border-collapse text-sm max-md:block md:min-w-[900px]">
                <caption className="sr-only">
                  Conversaciones de VantiOS. Ordená con los botones de los encabezados; abrí una con Enter.
                </caption>
                <thead className="max-md:block">
                  <tr className="max-md:flex max-md:overflow-x-auto max-md:px-3">
                    {th('fecha', 'Fecha')}
                    {th('persona', 'Persona')}
                    {th('titulo', 'Conversación')}
                    {th('turnos', 'Turnos', true)}
                    {th('herramientas', 'Herramientas', true)}
                    {th('costo', 'Costo', true)}
                    {th('latencia', 'Latencia', true)}
                    {th('estado', 'Estado')}
                  </tr>
                </thead>
                <tbody className="max-md:block">
                  {query.isPending ? (
                    <tr className="max-md:block">
                      <td colSpan={8} className="max-md:block px-5 py-8 text-center text-sm text-text-muted">
                        Cargando conversaciones…
                      </td>
                    </tr>
                  ) : query.isError ? (
                    <tr className="max-md:block">
                      <td colSpan={8} className="max-md:block px-5 py-8 text-center">
                        <p role="alert" className="text-sm text-status-danger">
                          {query.error.message || 'No se pudieron cargar las conversaciones.'}
                        </p>
                        <button type="button" className={`${btnPrimary} mt-3`} onClick={() => void query.refetch()}>
                          Reintentar
                        </button>
                      </td>
                    </tr>
                  ) : rows.length === 0 ? (
                    <tr className="max-md:block">
                      <td colSpan={8} className="max-md:block px-5 py-8">
                        <div className="flex flex-col items-center gap-1 rounded-lg border border-dashed border-border-strong bg-background px-4 py-7 text-center text-sm text-text-muted">
                          <b className="text-text-main">No hay conversaciones con estos filtros</b>
                          <span>Probá con otro rango de fechas o sacá algún filtro.</span>
                          <button type="button" className={`${btn} mt-2`} onClick={clear}>
                            Limpiar filtros
                          </button>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    rows.map((row) => {
                      const when = formatDayCell(row.createdAt);
                      return (
                        <tr
                          key={row.id}
                          onClick={() => onOpen(row.id)}
                          className={`cursor-pointer border-b border-border-subtle last:border-b-0 hover:bg-surface-alt max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-4 max-md:gap-y-1.5 max-md:px-5 max-md:py-3 ${
                            lastOpened === row.id ? 'bg-primary-soft' : ''
                          }`}
                        >
                          <td className="whitespace-nowrap px-2 py-2 pl-5 max-md:order-3 max-md:p-0">
                            <b className="block font-semibold">{when.day}</b>
                            <span className="block text-xs text-text-muted">{when.sub}</span>
                          </td>
                          <td className="px-2 py-2 max-md:order-2 max-md:basis-full max-md:p-0">
                            <div className="flex items-center gap-2.5 whitespace-nowrap">
                              <span
                                aria-hidden="true"
                                className="grid h-8 w-8 flex-none place-items-center rounded-full border border-primary-soft bg-primary-soft text-xs font-bold text-primary"
                              >
                                {initials(row.personName)}
                              </span>
                              <b className="font-semibold">{row.personName}</b>
                            </div>
                          </td>
                          <td className="max-w-[200px] 2xl:max-w-[260px] px-2 py-2 max-md:order-1 max-md:max-w-full max-md:basis-full max-md:p-0">
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                onOpen(row.id);
                              }}
                              title={row.title ?? ''}
                              className="block max-w-full truncate text-left font-semibold text-text-main hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                            >
                              {row.title || 'Sin título'}
                            </button>
                            {row.appSlug ? (
                              <span className="mt-0.5 inline-block rounded border border-border-strong bg-surface px-1.5 text-xs font-semibold text-text-main">
                                {appLabel(row.appSlug)}
                              </span>
                            ) : null}
                          </td>
                          <td data-label="Turnos:" className={`px-2 py-2 text-right tabular-nums ${PHONE_FACT}`}>{row.turns}</td>
                          <td
                            data-label="Herramientas:"
                            className={`px-2 py-2 text-right tabular-nums ${PHONE_FACT} ${row.toolCalls === 0 ? 'text-text-muted' : ''}`}
                          >
                            {row.toolCalls}
                          </td>
                          <td data-label="Costo:" className={`whitespace-nowrap px-2 py-2 text-right tabular-nums ${PHONE_FACT}`}>
                            {formatUsdMicro(row.costMicroUsd)}
                          </td>
                          <td
                            data-label="Latencia:"
                            className={`whitespace-nowrap px-2 py-2 text-right tabular-nums ${PHONE_FACT} ${
                              row.avgLatencyMs != null && row.avgLatencyMs > 10_000 ? 'font-bold text-status-danger' : ''
                            }`}
                          >
                            {row.avgLatencyMs != null ? formatSeconds(row.avgLatencyMs) : '–'}
                          </td>
                          <td className="px-2 py-2 pr-5 max-md:order-5 max-md:p-0">
                            <StatePills row={row} />
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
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
