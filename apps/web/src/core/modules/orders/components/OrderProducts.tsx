'use client';

/**
 * The products of an order in «Detalles»: what was asked and what there is. In borrador the
 * quantity changes and lines are added or removed here, and the page shows what the server answers.
 */

import { useRef, useState } from 'react';
import Link from 'next/link';
import type { OrderCurrencyTotalDto, OrderDto, OrderLineDto } from '@vantegrate/api-types';
import DataTable, { type DataTableColumn } from '@/core/components/ui/DataTable';
import { QuantityInput } from '@/core/components/forms/QuantityInput';
import type { LookupOption } from '@/core/components/forms/lookupOptions';
import OrderItemCreateButton from '@/core/components/entity/OrderItemCreateButton';
import { OrderTotals } from '@/core/components/entity/RelatedList';
import { usePermissions } from '@/core/components/entity/PermissionProvider';
import { useRecordChange } from '@/core/components/entity/RecordChange';
import { sqlOrderToEnvelope } from '@/core/lib/registry/sqlOrderHelpers';
import { errorCopyForCode } from '@/core/lib/errors/errorCopy';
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
          className="break-words font-semibold text-primary hover:underline"
        >
          {line.productName}
        </Link>
      )}
      {line.productSku ? <div className="break-words text-xs text-text-muted">{line.productSku}</div> : null}
    </div>
  );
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
  // A refused quantity goes back to the stored one: the field is mounted again.
  const [refusals, setRefusals] = useState(0);
  const asked = useRef<Record<string, number>>({});
  const lines = Array.isArray(data.items) ? (data.items as OrderLineDto[]) : [];
  const totals = Array.isArray(data.totals) ? (data.totals as OrderCurrencyTotalDto[]) : [];
  const editable = Boolean(change) && data.status === 'borrador' && Boolean(grants?.includes('orders:edit'));
  const removable = editable && lines.length > 1;

  function refuse(message: string) {
    asked.current = {};
    setError(message);
    setRefusals((n) => n + 1);
  }

  function send(action: 'set-qty' | 'remove-item', body: object, failed: string, saved?: () => void) {
    change?.enqueue(async () => {
      try {
        const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/actions/${action}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const { code = '' } = (await res.json().catch(() => ({}))) as { code?: string };
          refuse(REFUSALS[code] ?? errorCopyForCode(code) ?? `${failed} Intentá de nuevo.`);
          return;
        }
        setError(null);
        saved?.();
        change.apply(sqlOrderToEnvelope((await res.json()) as OrderDto));
      } catch {
        refuse(`${failed} Revisá tu conexión e intentá de nuevo.`);
      }
    });
  }

  function setQty(line: OrderLineDto, qty: number) {
    if (qty < 1) {
      refuse('La cantidad va de 1 en adelante.');
      return;
    }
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
          key={`${line.id}:${refusals}`}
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

  const columns: DataTableColumn<OrderLineDto>[] = [
    { key: 'product', header: 'Producto', minWidth: 200, rowHeader: true, cell: (l) => <ProductName line={l} /> },
    { key: 'price', header: 'Precio', width: 120, align: 'right', cell: price },
    { key: 'qty', header: 'Cantidad', width: 110, align: 'right', cell: quantity },
    ...(showsStock
      ? [{ key: 'available', header: 'Hay', width: 80, align: 'right' as const, cell: (l: OrderLineDto) => l.available ?? '—' }]
      : []),
    { key: 'subtotal', header: 'Subtotal', width: 130, align: 'right', cell: subtotal },
    ...(removable
      ? [{ key: 'remove', header: 'Acciones', headerNode: <span className="sr-only">Acciones</span>, width: 90, align: 'right' as const, cell: remove }]
      : []),
  ];

  return (
    <section aria-labelledby="order-products-title" className="space-y-3 border-b border-border-subtle p-5 md:p-6">
      <div className="flex items-center justify-between gap-3">
        <h3 id="order-products-title" className="font-display text-sm font-bold tracking-tight text-text-main">
          {TITLE}
        </h3>
        {editable ? (
          <OrderItemCreateButton
            orderId={orderId}
            compact
            lookupOptions={lookupOptions}
            currencies={totals.map((t) => t.currency)}
          />
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-status-danger">
          {error}
        </p>
      ) : null}
      {lines.length === 0 ? (
        <p className="text-sm text-text-muted">Este pedido no tiene productos.</p>
      ) : (
        <>
          <DataTable
            rows={lines}
            columns={columns}
            rowKey={(l) => l.id}
            ariaLabel={TITLE}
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
            <p className="text-sm text-text-muted">
              Un pedido lleva al menos un producto: para quitar este, agregá otro primero o cancelá el pedido.
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
