'use client';

/** «Movimientos de stock» of a product: newest first, by pages. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import DataTable, { type DataTableColumn, type DataTableSort } from '@/core/components/ui/DataTable';
import RecordSection, {
  SECTION_BUTTON,
  SECTION_CONTROL,
  SectionMessage,
  SortSelect,
  TableLoading,
} from '@/core/components/entity/RecordSection';
import { useFieldAccess } from '@/core/components/entity/PermissionProvider';
import { sortOfMember } from '@/core/lib/localSort';
import { usePageState } from '@/core/lib/pageState';
import { useKeptFocus } from '@/core/hooks/useKeptFocus';
import { rethrowNavigation } from '@/core/components/entity/actionErrors';
import { userMessage } from '@/core/lib/errors/userError';
import type { StockMovementDto } from '@vantegrate/api-types';
import { stockMovementsAction, type MovementsQuery, type StockMovementsResult } from '../actions';

const TITLE = 'Movimientos de stock';

const WHAT: Readonly<Record<string, string>> = {
  seed: 'Stock inicial',
  confirm: 'Pedido confirmado',
  cancel: 'Pedido cancelado',
  rollback: 'Pedido vuelto a borrador',
  adjust: 'Ajuste',
  count: 'Ajuste por conteo',
  received: 'Entró mercadería',
  lost: 'Rotura o pérdida',
};

/** The platform's, until the tenant's is known or when the browser does not have it. */
const PLATFORM_ZONE = 'America/Argentina/Buenos_Aires';

/** Times in the zone the days of the filter are lived in. */
function timesIn(timeZone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat('es-AR', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return timesIn(PLATFORM_ZONE);
  }
}

const columnsIn = (when: Intl.DateTimeFormat): DataTableColumn<StockMovementDto>[] => [
  {
    key: 'what',
    header: 'Qué pasó',
    minWidth: 200,
    rowHeader: true,
    sortable: true,
    cellClassName: 'whitespace-normal text-left font-normal',
    cell: (m) => (
      <div className="min-w-0">
        <div>{WHAT[m.reason] ?? 'Movimiento'}</div>
        <div className="text-xs text-text-muted break-words">
          {m.orderId && m.orderNumber ? (
            <Link href={`/sellium/orders/${m.orderId}`} className="text-primary hover:underline @max-[639px]:inline-flex @max-[639px]:min-h-11 @max-[639px]:items-center">
              {m.orderNumber}
            </Link>
          ) : null}
          {m.orderId && m.actorName ? ' · ' : null}
          {m.actorName}
        </div>
        {m.note ? <div className="text-xs text-text-muted break-words">{m.note}</div> : null}
      </div>
    ),
  },
  { key: 'when', header: 'Fecha', width: 160, sortable: true, cell: (m) => when.format(new Date(m.createdAt)) },
  {
    key: 'change',
    header: 'Cambio',
    width: 120,
    sortable: true,
    align: 'right',
    cell: (m) => (
      <span className={m.change < 0 ? 'text-status-danger' : 'text-status-success'}>
        {m.change < 0 ? '−' : '+'}
        {Math.abs(m.change)}
      </span>
    ),
  },
  { key: 'left', header: 'Quedó', width: 110, sortable: true, align: 'right', cell: (m) => m.quantity },
];

/** `version` changes when the record does, so the list is read again from its newest page. */
export default function StockMovements({ recordId, version }: { recordId: string; version?: string }) {
  const field = useFieldAccess('stock');
  if (!field.canRead) return null;
  return <Movements key={`${recordId}:${version ?? ''}`} recordId={recordId} />;
}

type Filters = Pick<MovementsQuery, 'reason' | 'from' | 'to'>;

const NO_FILTERS: Filters = {};

function queryOf(sort: DataTableSort | null, filters: Filters): MovementsQuery {
  const query: MovementsQuery = {};
  if (sort) query.sort = sort.direction === 'desc' ? `-${sort.key}` : sort.key;
  if (filters.reason) query.reason = filters.reason;
  if (filters.from) query.from = filters.from;
  if (filters.to) query.to = filters.to;
  return query;
}

function viewOf(members: string): { sort: DataTableSort | null; filters: Filters } {
  const found = new URLSearchParams(members);
  const filters: Filters = {};
  for (const name of ['reason', 'from', 'to'] as const) {
    const value = found.get(name);
    if (value) filters[name] = value;
  }
  return { sort: sortOfMember(found.get('sort')), filters };
}

async function load(
  recordId: string,
  cursor: string | undefined,
  query: MovementsQuery,
): Promise<StockMovementsResult> {
  try {
    return Object.keys(query).length > 0
      ? await stockMovementsAction(recordId, cursor, query)
      : await stockMovementsAction(recordId, cursor);
  } catch (err) {
    rethrowNavigation(err);
    return { kind: 'error', error: userMessage(err, 'No se pudieron cargar los movimientos.') };
  }
}

function Movements({ recordId }: { recordId: string }) {
  const [items, setItems] = useState<StockMovementDto[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [zone, setZone] = useState(PLATFORM_ZONE);
  const columns = useMemo(() => columnsIn(timesIn(zone)), [zone]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Its order and filters are the address's, so coming back finds them.
  const [kept, keep] = usePageState('mv.');
  const { sort, filters } = viewOf(kept);
  // An answer to an order or filter that was left behind says nothing.
  const asked = useRef(0);
  const [section, keepFocus] = useKeptFocus<HTMLDivElement>();

  const read = useCallback(
    (from: string | undefined, query: MovementsQuery) => {
      const mine = ++asked.current;
      return load(recordId, from, query).then((result) => {
        if (mine !== asked.current) return;
        setBusy(false);
        if (result.kind === 'error') {
          setError(result.error);
          return;
        }
        setError(null);
        setZone(result.timeZone ?? PLATFORM_ZONE);
        setItems((current) => (from ? [...(current ?? []), ...result.items] : result.items));
        setCursor(result.nextCursor ?? null);
      });
    },
    [recordId],
  );

  useEffect(() => {
    const view = viewOf(kept);
    void read(undefined, queryOf(view.sort, view.filters));
  }, [read, kept]);

  const show = (nextSort: DataTableSort | null, nextFilters: Filters) => {
    const members = new URLSearchParams(Object.entries(queryOf(nextSort, nextFilters)));
    if (members.toString() === kept) return;
    setCursor(null);
    setBusy(true);
    keep(members);
  };
  const more = (from?: string) => {
    setBusy(true);
    void read(from, queryOf(sort, filters));
  };

  const filtered = Boolean(filters.reason || filters.from || filters.to);
  const newestFirst = !sort || (sort.key === 'when' && sort.direction === 'desc');
  const day = (member: 'from' | 'to', label: string) => (
    <label className="flex items-center gap-2 text-sm text-text-muted">
      <span className="w-12 shrink-0 @min-[640px]:w-auto">{label}</span>
      <input
        type="date"
        className={`${SECTION_CONTROL} flex-1`}
        value={filters[member] ?? ''}
        onChange={(event) => show(sort, { ...filters, [member]: event.target.value })}
      />
    </label>
  );

  return (
    <div ref={section}>
    <RecordSection
      title={TITLE}
      testId="stock-movements"
      busy={busy && items !== null}
      toolbar={
        <div className="flex flex-col gap-2 @min-[640px]:flex-row @min-[640px]:flex-wrap @min-[640px]:items-center @min-[640px]:gap-3">
          <label className="flex items-center gap-2 text-sm text-text-muted">
            <span className="w-12 shrink-0 @min-[640px]:w-auto">Motivo</span>
            <select
              className={`${SECTION_CONTROL} flex-1`}
              value={filters.reason ?? ''}
              onChange={(event) => show(sort, { ...filters, reason: event.target.value })}
            >
              <option value="">Todos</option>
              {Object.entries(WHAT).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {day('from', 'Desde')}
          {day('to', 'Hasta')}
          {filtered ? (
            <button
              type="button"
              className={SECTION_BUTTON}
              onClick={(event) => {
                keepFocus(event.currentTarget, (root) => root.querySelector('select'));
                show(sort, NO_FILTERS);
              }}
            >
              Quitar filtros
            </button>
          ) : null}
          <SortSelect columns={columns} sort={sort} onChange={(next) => show(next, filters)} />
        </div>
      }
    >
      {items && items.length > 0 ? (
        <DataTable
          rows={items}
          columns={columns}
          rowKey={(m) => m.id}
          ariaLabel={TITLE}
          sort={sort}
          onSortChange={(next) => show(next, filters)}
          renderMobileCard={(m) => (
            <div className="space-y-1 text-sm">
              <div className="flex items-start justify-between gap-3">
                {columns[0].cell(m)}
                <span className="shrink-0 font-semibold tabular-nums">{columns[2].cell(m)}</span>
              </div>
              <div className="flex justify-between gap-3 text-text-muted">
                <span className="tabular-nums">{columns[1].cell(m)}</span>
                <span className="tabular-nums">{`Quedó ${m.quantity}`}</span>
              </div>
            </div>
          )}
        />
      ) : items ? (
        <SectionMessage
          title={filtered ? 'No encontramos movimientos con esos filtros.' : 'Todavía no hay movimientos.'}
        />
      ) : error ? null : (
        <TableLoading label="Cargando…" />
      )}
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm text-status-danger">
          {error}{' '}
          <button type="button" className={SECTION_BUTTON} disabled={busy} onClick={() => more(cursor ?? undefined)}>
            Reintentar
          </button>
        </div>
      ) : null}
      {items && items.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle bg-surface-alt/40 px-4 py-2.5 text-xs text-text-muted">
          <span tabIndex={-1} data-count>
            {items.length} {items.length === 1 ? 'movimiento' : 'movimientos'}
          </span>
          {cursor && !error ? (
            <button
              type="button"
              className={SECTION_BUTTON}
              aria-disabled={busy}
              onClick={(event) => {
                if (busy) return;
                keepFocus(event.currentTarget, (root) => root.querySelector('[data-count]'));
                more(cursor);
              }}
            >
              {newestFirst ? 'Ver anteriores' : 'Ver más'}
            </button>
          ) : null}
        </div>
      ) : null}
    </RecordSection>
    </div>
  );
}
