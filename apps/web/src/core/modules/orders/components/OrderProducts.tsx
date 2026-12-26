'use client';

/**
 * The products of an order in «Detalles»: what was asked and what there is. In borrador the
 * quantity changes and lines are added or removed here, and the page shows what the server answers.
 */

import { useRef, useState } from 'react';
import Link from 'next/link';
import type { OrderCurrencyTotalDto, OrderDto, OrderLineDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import RecordSection, { SECTION_BUTTON, SectionMessage, SortSelect } from '@/core/components/entity/RecordSection';
import { sortRows, useKeptSort, type SortValue } from '@/core/lib/localSort';
import { QuantityInput } from '@/core/components/forms/QuantityInput';
import type { LookupOption } from '@/core/components/forms/lookupOptions';
import OrderItemCreateButton from '@/core/components/entity/OrderItemCreateButton';
import OrderTotals from '@/core/components/entity/OrderTotals';
import { usePermissions } from '@/core/components/entity/PermissionProvider';
import { useRecordChange } from '@/core/components/entity/RecordChange';
import { sqlOrderToEnvelope } from '@/core/lib/registry/sqlOrderHelpers';
import { errorCopyForCode } from '@/core/lib/errors/errorCopy';
import { userMessage } from '@/core/lib/errors/userError';
import { formatCents } from '@/core/lib/money';

const TITLE = 'Productos';

const REFUSALS: Readonly<Record<string, string>> = {
  ORDER_ITEM_NOT_FOUND:
    'Esa línea ya no está: otra persona la quitó. Recargá la página para ver el pedido como está ahora.',
  INVALID_STATE_TRANSITION: 'El pedido ya no está en borrador. Recargá la página.',
};

function ProductName({ line }: { line: OrderLineDto }) {
  return (
    <div className="min-w-0 whitespace-normal">
      {!line.productName ? (
        <span className="text-text-muted">No disponible</span>
      ) : line.productDeleted ? (
        <>
          <span className="break-words">{line.productName}</span>{' '}
          <span className="text-xs text-status-danger">Eliminado</span>
        </>
      ) : (
        <Link
          href={`/sellium/products/${line.productId}`}
          className="break-words font-semibold text-primary hover:underline @max-[639px]:inline-flex @max-[639px]:min-h-11 @max-[639px]:items-center"
        >
          {line.productName}
        </Link>
      )}
      {line.productSku ? <div className="break-words text-xs text-text-muted">{line.productSku}</div> : null}
    </div>
  );
}

/** A change the server refused because it was busy. */
interface Unsaved {
  /** The quantity the line held then. */
  stored: number;
  /** What was asked; none for taking the line out. */
  qty?: number;
  message: string;
  again: () => void;
}

export default function OrderProducts({
  orderId,
  data,
  lookupOptions,
}: {
  orderId: string;
  data: Record<string, unknown>;
  lookupOptions?: LookupOption[];
}) {
  const { grants } = usePermissions();
  const change = useRecordChange();
  const [error, setError] = useState<string | null>(null);
  // Lines refused only because the company was busy: each keeps its own notice and try again.
  const [unsaved, setUnsaved] = useState<Record<string, Unsaved>>({});
  const [sort, setSort] = useKeptSort('lines.');
  // A refused quantity goes back to the stored one: its field is mounted again.
  const [refusals, setRefusals] = useState<Record<string, number>>({});
  const asked = useRef<Record<string, number>>({});
  const lines = Array.isArray(data.items) ? (data.items as OrderLineDto[]) : [];
  const totals = Array.isArray(data.totals) ? (data.totals as OrderCurrencyTotalDto[]) : [];
  const editable = Boolean(change) && data.status === 'borrador' && Boolean(grants?.includes('orders:edit'));
  const removable = editable && lines.length > 1;

  const saidOf = (id: string, notice?: Unsaved) =>
    setUnsaved((all) => {
      const next = { ...all };
      if (notice) next[id] = notice;
      else delete next[id];
      return next;
    });
  // A line that left, or that someone else changed, has nothing of ours left to save.
  const pending = lines.flatMap((l) => (unsaved[l.id]?.stored === l.qty ? [{ line: l, ...unsaved[l.id]! }] : []));

  function refuse(id: string, message: string) {
    delete asked.current[id];
    saidOf(id);
    setError(message);
    setRefusals((all) => ({ ...all, [id]: (all[id] ?? 0) + 1 }));
  }

  function send(
    action: 'set-qty' | 'remove-item',
    body: { itemId: string; qty?: number },
    failed: string,
    saved?: () => void,
  ) {
    const id = body.itemId;
    const stored = lines.find((l) => l.id === id)?.qty ?? 0;
    saidOf(id);
    change?.enqueue(async () => {
      try {
        const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/actions/${action}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const answer = (await res.json().catch(() => ({}))) as { code?: string; message?: string };
          const { code = '' } = answer;
          if (code === 'BUSY') {
            // What was written stays in its field.
            delete asked.current[id];
            saidOf(id, {
              stored,
              qty: body.qty,
              message: userMessage(answer, `${failed} Probá de nuevo en unos segundos.`),
              again: () => send(action, body, failed, saved),
            });
            return;
          }
          refuse(id, REFUSALS[code] ?? errorCopyForCode(code) ?? `${failed} Intentá de nuevo.`);
          return;
        }
        setError(null);
        saved?.();
        change.apply(sqlOrderToEnvelope((await res.json()) as OrderDto));
      } catch {
        refuse(id, `${failed} Revisá tu conexión e intentá de nuevo.`);
      }
    });
  }

  function setQty(line: OrderLineDto, qty: number) {
    if (qty < 1) {
      refuse(line.id, 'La cantidad va de 1 en adelante.');
      return;
    }
    // Written again, or back to what is stored: the old refusal says nothing any more.
    saidOf(line.id);
    if (qty === (asked.current[line.id] ?? line.qty)) return;
    asked.current[line.id] = qty;
    // Once saved, the line's own number is what to compare with: another person may change it.
    send('set-qty', { itemId: line.id, qty }, 'No se pudo cambiar la cantidad.', () => {
      if (asked.current[line.id] === qty) delete asked.current[line.id];
    });
  }

  function removeLine(line: OrderLineDto) {
    // A second press while the first is on its way is the same request.
    if (asked.current[line.id] === 0) return;
    asked.current[line.id] = 0;
    send('remove-item', { itemId: line.id }, 'No se pudo quitar el producto.');
  }

  const name = (line: OrderLineDto) => line.productName ?? 'producto no disponible';
  const quantity = (line: OrderLineDto) =>
    editable ? (
      <div className="ml-auto w-20">
        <QuantityInput
          key={`${line.id}:${refusals[line.id] ?? 0}`}
          id={`order-qty-${line.id}`}
          label={`Cantidad de ${name(line)}`}
          value={line.qty}
          onCommit={(qty) => setQty(line, qty)}
        />
      </div>
    ) : (
      <span className="tabular-nums">{line.qty}</span>
    );
  const remove = (line: OrderLineDto) => (
    <button
      type="button"
      aria-label={`Quitar ${name(line)}`}
      onClick={() => removeLine(line)}
      className="min-h-11 rounded-md px-2 text-sm font-semibold text-status-danger hover:bg-status-danger-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 sm:min-h-9"
    >
      Quitar
    </button>
  );
  const price = (line: OrderLineDto) => formatCents(line.unitPriceCents, line.currency);
  const subtotal = (line: OrderLineDto) => formatCents(line.qty * line.unitPriceCents, line.currency);
  // Without read on the stock the server says nothing about it, and there is no column.
  const showsStock = lines.some((l) => l.available !== undefined);

  const values: Record<string, (l: OrderLineDto) => SortValue> = {
    product: (l) => l.productName,
    price: (l) => l.unitPriceCents,
    qty: (l) => l.qty,
    available: (l) => l.available,
    subtotal: (l) => l.qty * l.unitPriceCents,
  };
  const columns: DataTableColumn<OrderLineDto>[] = [
    { key: 'product', header: 'Producto', minWidth: 200, rowHeader: true, sortable: true, cell: (l) => <ProductName line={l} /> },
    { key: 'price', header: 'Precio', width: 120, align: 'right', sortable: true, cell: price },
    { key: 'qty', header: 'Cantidad', width: 120, align: 'right', sortable: true, cell: quantity },
    ...(showsStock
      ? [{ key: 'available', header: 'Hay', width: 80, align: 'right' as const, sortable: true, cell: (l: OrderLineDto) => l.available ?? '—' }]
      : []),
    { key: 'subtotal', header: 'Subtotal', width: 130, align: 'right', sortable: true, cell: subtotal },
    ...(removable
      ? [{ key: 'remove', header: 'Acciones', headerNode: <span className="sr-only">Acciones</span>, width: 90, align: 'right' as const, cell: remove }]
      : []),
  ];

  return (
    <RecordSection
      title={TITLE}
      count={lines.length}
      actions={
        editable ? (
          <OrderItemCreateButton
            orderId={orderId}
            compact
            lookupOptions={lookupOptions}
            currencies={totals.map((t) => t.currency)}
          />
        ) : null
      }
      toolbarNarrowOnly
      toolbar={
        lines.length > 1 ? (
          <SortSelect columns={columns.filter((c) => c.sortable)} sort={sort} onChange={setSort} />
        ) : undefined
      }
    >
      {error ? (
        <p role="alert" className="border-b border-border-subtle px-4 py-2 text-sm text-status-danger">
          {error}
        </p>
      ) : null}
      {pending.length > 0 ? (
        <div role="alert" className="border-b border-border-subtle px-4 py-2 text-sm text-status-danger">
          <p className="font-semibold">Hay cambios sin guardar. Si confirmás ahora, el pedido queda con lo guardado.</p>
          <ul>
            {pending.map(({ line, qty, message, again }) => (
              <li key={line.id} className="flex flex-wrap items-center gap-2 py-1">
                <span>
                  {qty === undefined
                    ? `${name(line)}: no se quitó. ${message}`
                    : `${name(line)}: escribiste ${qty} y quedó guardado ${line.qty}. ${message}`}
                </span>
                <button type="button" className={SECTION_BUTTON} onClick={again}>
                  Probar de nuevo
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {lines.length === 0 ? (
        <SectionMessage title="Este pedido no tiene productos." />
      ) : (
        <>
          <DataTable
            rows={sortRows(lines, sort, values)}
            columns={columns}
            rowKey={(l) => l.id}
            ariaLabel={TITLE}
            sort={sort}
            onSortChange={setSort}
            renderMobileCard={(line) => (
              <div className="space-y-2 text-sm">
                <ProductName line={line} />
                <div className="flex justify-between gap-3 text-text-muted">
                  <span className="tabular-nums">{price(line)}</span>
                  {showsStock && line.available !== undefined ? <span>{`Hay ${line.available}`}</span> : null}
                </div>
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span className="text-text-muted">Cantidad</span>
                    {quantity(line)}
                  </div>
                  <span className="font-bold tabular-nums text-text-main">{subtotal(line)}</span>
                </div>
                {removable ? <div className="text-right">{remove(line)}</div> : null}
              </div>
            )}
          />
          {totals.length > 0 ? <OrderTotals totals={totals} /> : null}
          {editable && lines.length === 1 ? (
            <p className="border-t border-border-subtle px-4 py-3 text-sm text-text-muted">
              Un pedido lleva al menos un producto: para quitar este, agregá otro primero o cancelá el pedido.
            </p>
          ) : null}
        </>
      )}
    </RecordSection>
  );
}
