'use client';

/** «Movimientos de stock» of a product: newest first, by pages. */

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { useFieldAccess } from '@/core/components/entity/PermissionProvider';
import { rethrowNavigation } from '@/core/components/entity/actionErrors';
import { userMessage } from '@/core/lib/errors/userError';
import type { StockMovementDto } from '@vantegrate/api-types';
import { stockMovementsAction, type StockMovementsResult } from '../actions';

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

const WHEN = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const COLUMNS: DataTableColumn<StockMovementDto>[] = [
  {
    key: 'what',
    header: 'Qué pasó',
    minWidth: 200,
    rowHeader: true,
    cellClassName: 'whitespace-normal text-left font-normal',
    cell: (m) => (
      <div className="min-w-0">
        <div>{WHAT[m.reason] ?? 'Movimiento'}</div>
        <div className="text-xs text-text-muted break-words">
          {m.orderId && m.orderNumber ? (
            <Link href={`/sellium/orders/${m.orderId}`} className="text-primary hover:underline">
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
  { key: 'when', header: 'Fecha', width: 160, cell: (m) => WHEN.format(new Date(m.createdAt)) },
  {
    key: 'change',
    header: 'Cambio',
    width: 90,
    align: 'right',
    cell: (m) => (
      <span className={m.change < 0 ? 'text-status-danger' : 'text-status-success'}>
        {m.change < 0 ? '−' : '+'}
        {Math.abs(m.change)}
      </span>
    ),
  },
  { key: 'left', header: 'Quedó', width: 90, align: 'right', cell: (m) => m.quantity },
];

/** `version` changes when the record does, so the list is read again from its newest page. */
export default function StockMovements({ recordId, version }: { recordId: string; version?: string }) {
  const field = useFieldAccess('stock');
  if (!field.canRead) return null;
  return <Movements key={`${recordId}:${version ?? ''}`} recordId={recordId} />;
}

async function load(recordId: string, cursor?: string): Promise<StockMovementsResult> {
  try {
    return await stockMovementsAction(recordId, cursor);
  } catch (err) {
    rethrowNavigation(err);
    return { kind: 'error', error: userMessage(err, 'No se pudieron cargar los movimientos.') };
  }
}

function Movements({ recordId }: { recordId: string }) {
  const [items, setItems] = useState<StockMovementDto[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const show = useCallback((result: StockMovementsResult, older: boolean) => {
    setBusy(false);
    if (result.kind === 'error') {
      setError(result.error);
      return;
    }
    setError(null);
    setItems((current) => (older ? [...(current ?? []), ...result.items] : result.items));
    setCursor(result.nextCursor ?? null);
  }, []);

  useEffect(() => {
    let live = true;
    void load(recordId).then((result) => {
      if (live) show(result, false);
    });
    return () => {
      live = false;
    };
  }, [recordId, show]);

  const more = (from?: string) => {
    setBusy(true);
    void load(recordId, from).then((result) => show(result, from !== undefined));
  };

  const button =
    'min-h-11 sm:min-h-9 text-sm font-semibold text-primary hover:underline disabled:opacity-50 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40';

  return (
    <section className="border-t border-border-subtle p-5 md:p-6 space-y-3" data-testid="stock-movements">
      <h3 className="font-display text-sm font-bold text-text-main tracking-tight">{TITLE}</h3>
      {items ? (
        <DataTable
          rows={items}
          columns={COLUMNS}
          rowKey={(m) => m.id}
          ariaLabel={TITLE}
          emptyTitle="Todavía no hay movimientos."
        />
      ) : error ? null : (
        <p className="text-sm text-text-muted">Cargando…</p>
      )}
      {error ? (
        <div role="alert" className="text-sm text-status-danger">
          {error}{' '}
          <button type="button" className={button} disabled={busy} onClick={() => more(cursor ?? undefined)}>
            Reintentar
          </button>
        </div>
      ) : null}
      {items && items.length > 0 ? (
        <div className="flex items-center justify-between gap-3 text-xs text-text-muted">
          <span>
            {items.length} {items.length === 1 ? 'movimiento' : 'movimientos'}
          </span>
          {cursor && !error ? (
            <button type="button" className={button} disabled={busy} onClick={() => more(cursor)}>
              Ver anteriores
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
