// arch-guard-exempt-file: pre-existing per-object config (`sql:orders`, `Product`, `/api/orders/...`); the file name itself carries an Order token; PR5a does not own this debt.
'use client';

/**
 * Add a product line to an existing Pedido (order_items), borrador only.
 * Uses the same LookupField combobox as every other generic modal.
 *
 * REQ-ORDER-130: front-line stock validation. When the selected product's
 * `lookupOptions[].stock` is known and qty exceeds it, the submit button
 * is disabled and a warning chip is rendered below the qty input. The
 * backend (addOrderItemService) is the source of truth and will still
 * reject with STOCK_INSUFFICIENT if a stale front-end check slips through.
 */

import { useCallback, useId, useMemo, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import LookupField from '@/core/components/forms/LookupField';
import type { LookupOption } from '@/core/components/forms/lookupOptions';
import { currencyBlocked, formatCents, otherCurrencyReason } from '@/core/lib/money';
import { QuantityInput } from '@/core/components/forms/QuantityInput';
import Modal from '@/core/components/ui/Modal';
import { useToast } from '@/core/components/ui/Toast';
import type { FieldDefinition } from '@/core/types/customObjects';
import { errorCopyForCode } from '@/core/lib/errors/errorCopy';
import { SafeError, answerLost, errorText, userMessage } from '@/core/lib/errors/userError';
import { usePermissions } from './PermissionProvider';
import { useRecordChange } from './RecordChange';
import { sqlOrderToEnvelope, type SqlOrder } from '@/core/lib/registry/sqlOrderHelpers';

export interface OrderItemCreateButtonProps {
  orderId: string;
  compact?: boolean;
  /**
   * Combobox options for the Product lookup. `stock` is OPTIONAL: when
   * present for the currently selected product, the modal blocks submit
   * when qty > stock. When absent, the modal skips the qty check (defensive:
   * a missing stock field means the registry fetch failed).
   */
  lookupOptions?: LookupOption[];
  /** The currencies of the lines the order already has. */
  currencies?: string[];
}

const ADD_FAILED = 'No se pudo agregar el producto. Intentá de nuevo.';

const PRODUCT_LOOKUP_FIELD: FieldDefinition = {
  id: 'order-item-create-productId',
  objectId: 'sql:orders',
  apiName: 'productId',
  label: 'Producto',
  kind: 'lookup',
  required: true,
  isUnique: false,
  defaultValue: null,
  config: { targetObjectKey: 'Product' },
  isIndexed: false,
  isActive: true,
  displayOrder: 1,
  version: 1,
  createdAt: '',
  updatedAt: '',
};

export default function OrderItemCreateButton({
  orderId,
  compact = false,
  lookupOptions,
  currencies = [],
}: OrderItemCreateButtonProps) {
  const formId = useId();
  const [refused, setRefused] = useState<string>();
  // The line may have been added and its answer lost.
  const [lost, setLost] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [productId, setProductId] = useState('');
  const [qty, setQty] = useState(1);
  const [pending, setPending] = useState(false);
  const router = useRouter();
  const change = useRecordChange();
  // Rust: add-item is an order action, it needs orders:edit (fail-closed without grants).
  const { grants } = usePermissions();
  const canAddItem = Boolean(grants?.includes('orders:edit'));
  const { toast } = useToast();

  // A product found by searching is not in `lookupOptions`: its stock comes with the pick.
  const [picked, setPicked] = useState<LookupOption | null>(null);
  const selected = useMemo(
    () =>
      lookupOptions?.find((opt) => opt.value === productId) ??
      (picked?.value === productId ? picked : null),
    [lookupOptions, productId, picked],
  );
  const available = selected?.stock;
  const reason = otherCurrencyReason(currencies);
  const hasStock = typeof available === 'number';
  const exceedsStock = hasStock && qty > (available as number);
  const submitDisabled = pending || exceedsStock;

  const reset = useCallback(() => {
    setProductId('');
    setQty(1);
    setPending(false);
    setRefused(undefined);
    setLost(false);
    setBusy(null);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitDisabled) return;
    const stuck = event.currentTarget.querySelector<HTMLElement>('[data-problem]');
    if (stuck) {
      stuck.focus();
      return;
    }
    if (!productId.trim()) {
      toast({
        title: 'Elegí un producto',
        type: 'error',
      });
      return;
    }
    setPending(true);
    setRefused(undefined);
    setLost(false);
    setBusy(null);
    let answered: number | undefined;
    try {
      const res = await fetch(
        `/api/orders/${encodeURIComponent(orderId)}/actions/add-item`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ productId: productId.trim(), qty }),
        },
      );
      answered = res.status;
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          code?: string;
          error?: string;
          message?: string;
        };
        // Nothing was added: what was chosen and typed stays, to send again.
        if (body.code === 'BUSY') {
          setBusy(userMessage(body, 'No se agregó nada. Probá de nuevo en unos segundos.'));
          setPending(false);
          return;
        }
        // It belongs to the product: what was chosen and typed stays. The order is read again.
        if (body.code === 'ORDER_CURRENCY_MISMATCH') {
          setRefused(errorCopyForCode(body.code));
          setPending(false);
          router.refresh();
          return;
        }
        // It belongs to the product chosen: said by name, under it.
        if (body.code === 'PRODUCT_NOT_FOUND' && selected) {
          setRefused(`${selected.label} ya no existe.`);
          setPending(false);
          return;
        }
        throw new SafeError(
          (body.code ? errorCopyForCode(body.code) : undefined) ??
            errorText({
              status: res.status,
              detail: body.message ?? body.error,
              fallback: ADD_FAILED,
            }),
        );
      }
      const added = change ? ((await res.json()) as SqlOrder) : null;
      toast({
        title: 'Producto agregado',
        type: 'success',
      });
      setOpen(false);
      reset();
      if (change && added) change.apply(sqlOrderToEnvelope(added));
      else router.refresh();
    } catch (err) {
      // No answer at all, a failure of the server or a body that never arrived: look before adding again.
      if (answered === undefined || answered < 400 || answerLost({ status: answered })) {
        setLost(true);
        setPending(false);
        router.refresh();
        return;
      }
      toast({
        title: 'No se pudo agregar',
        description: userMessage(err, ADD_FAILED),
        type: 'error',
      });
      setPending(false);
    }
  }

  if (!canAddItem) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => {
          reset();
          setOpen(true);
        }}
        data-testid="related-list-create"
        className={
          compact
            ? 'shrink-0 inline-flex items-center min-h-11 sm:min-h-9 px-2.5 rounded-md text-xs font-semibold text-white bg-primary hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40'
            : 'inline-flex items-center min-h-9 px-3 rounded-md text-sm font-semibold text-white bg-primary hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40'
        }
        aria-label="Agregar producto a este pedido"
      >
        Agregar producto
      </button>
      <Modal
        description="Sumá un producto del catálogo a este pedido."
        open={open}
        onClose={() => {
          if (pending) return;
          setOpen(false);
          reset();
        }}
        title="Agregar producto"
        size="sm"
        mobileSheet
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setOpen(false);
                reset();
              }}
              className="min-h-11 px-3 py-2 text-sm font-medium rounded-md hover:bg-surface-alt sm:min-h-9"
            >
              Cancelar
            </button>
            <button
              type="submit"
              form={formId}
              disabled={submitDisabled}
              className="min-h-11 sm:min-h-9 px-3 py-2 text-sm font-semibold text-white bg-primary rounded-md hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed"
              data-testid="order-item-create-submit"
              aria-disabled={submitDisabled}
            >
              {pending
                ? 'Agregando…'
                : exceedsStock
                  ? 'Cantidad supera el stock disponible'
                  : lost
                    ? 'Agregar de todos modos'
                  : busy
                  ? 'Probar de nuevo'
                    : 'Agregar'}
            </button>
          </div>
        }
      >
        <form id={formId} noValidate onSubmit={(event) => void submit(event)} className="record-form space-y-4">
          {busy ? (
            <p role="alert" className="text-sm text-status-danger">
              {busy}
            </p>
          ) : null}
          {lost ? (
            <p role="alert" className="text-sm text-status-danger">
              No se sabe si se agregó: no llegó la respuesta. Mirá los productos del pedido antes de intentar de nuevo.
            </p>
          ) : null}
          <div className="space-y-1.5">
            <label htmlFor="order-item-create-product" className="text-sm font-semibold text-text-main">
              Producto
            </label>
            <LookupField
              inputId="order-item-create-product"
              field={PRODUCT_LOOKUP_FIELD}
              value={productId}
              options={lookupOptions}
              error={refused}
              detailOf={(o) => (o.priceCents === undefined ? undefined : formatCents(o.priceCents, o.currency))}
              isBlocked={(o) => currencyBlocked(o.currency, currencies)}
              onChange={(next) => {
                setRefused(undefined);
                setProductId(next);
              }}
              onPick={setPicked}
            />
            {selected?.priceCents !== undefined ? (
              <p className="text-xs tabular-nums text-text-muted">
                {`Precio: ${formatCents(selected.priceCents, selected.currency)}`}
              </p>
            ) : null}
            {reason ? <p className="max-w-[56ch] text-sm text-text-muted">{reason}</p> : null}
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor="order-item-create-qty"
              className="text-sm font-medium text-text-main"
            >
              Cantidad
            </label>
            <QuantityInput
              id="order-item-create-qty"
              value={qty}
              disabled={pending}
              eager
              onCommit={setQty}
            />
            {exceedsStock ? (
              <div
                className="mt-1.5 inline-flex items-center gap-1.5 rounded-md border border-status-danger/30 bg-status-danger-soft px-2 py-1 text-xs font-medium text-status-danger"
                data-testid="order-item-create-stock-warning"
                role="status"
              >
                <span aria-hidden>⚠</span>
                <span>
                  Stock insuficiente: disponible {available}, pedido {qty}.
                </span>
              </div>
            ) : null}
            {hasStock && !exceedsStock ? (
              <p className="mt-1 text-xs text-text-muted">
                Stock disponible: {available}.
              </p>
            ) : null}
          </div>
        </form>
      </Modal>
    </>
  );
}
