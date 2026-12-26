'use client';

/**
 * Status action buttons of one Pedido (confirm / ship / deliver / cancel / rollback): one per
 * step the server says this person may run on it now (`steps`). Fail-closed: without steps
 * nothing renders. The backend repeats every check; failures show the Spanish copy of the error code (STOCK_INSUFFICIENT,
 * INVALID_STATE_TRANSITION, ...). `cancel` asks first, reading the order again; `confirm` tells a
 * screen reader why it is off (the screen shows it elsewhere).
 *
 * Lives next to OrderLineItemsEditor so the generic entity boundary stays free of Order UI.
 */

import { useEffect, useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  isNextOrderStep,
  orderSteps,
  type OrderStatusAction,
  sqlOrderToEnvelope,
  type SqlOrder,
} from '@/core/lib/registry/sqlOrderHelpers';
import type { RecordEnvelope } from '@/core/types/customObjects';
import { errorCopyForCode, humanizeErrorCode } from '@/core/lib/errors/errorCopy';
import { userMessage } from '@/core/lib/errors/userError';
import { recordActionClass } from '@/core/components/entity/RecordHeader';
import { useRecordChange } from '@/core/components/entity/RecordChange';
import Modal from '@/core/components/ui/Modal';
import FieldRenderer from '@/core/components/entity/FieldRenderer';
import type { FieldDefinition } from '@/core/types/customObjects';

const LABELS: Record<OrderStatusAction, string> = {
  confirm: 'Confirmar',
  ship: 'Enviar',
  deliver: 'Marcar entregado',
  cancel: 'Cancelar pedido',
  rollback: 'Volver a borrador',
};

export interface OrderStatusActionsProps {
  orderId: string;
  status: unknown;
  /** `OrderDto.steps`: the actions this person may run now. */
  steps: unknown;
  /** Called after a successful action; defaults to refreshing the route. */
  onDone?: () => void;
  /** The order as the record page holds it: number, lines and whether something is short. */
  data?: Record<string, unknown>;
  /** A change of the lines is on its way. */
  saving?: boolean;
  /** The order changed elsewhere: shows it as it is; defaults to what follows an action. */
  onStale?: (order: RecordEnvelope) => void;
  /** The schema's cancellation reason; asked only to who may write it. */
  reasonField?: FieldDefinition;
}

/** Why «Confirmar» is off, as far as the page knows; the server checks again. */
function confirmBlock(data: Record<string, unknown> | undefined): string | undefined {
  if (data?.stockShort === true) return 'No se puede confirmar: falta stock.';
  if (Array.isArray(data?.items) && data.items.length === 0) {
    return 'No se puede confirmar: el pedido no tiene productos.';
  }
  return undefined;
}

/** What cancelling does with the stock: only a confirmed order has taken it. */
function stockReturn(status: unknown, data: Record<string, unknown>): string {
  if (status !== 'confirmado') return 'Todavía no descontó stock, así que no hay nada para devolver.';
  const lines = Array.isArray(data.items) ? (data.items as Array<{ qty: number }>) : [];
  const units = lines.reduce((sum, line) => sum + line.qty, 0);
  return units === 1
    ? 'Vuelve al stock la unidad descontada.'
    : `Vuelven al stock las ${units.toLocaleString('es-AR')} unidades descontadas.`;
}

/**
 * «¿Cancelar?» reads the order when it opens: the page may be stale, and what the dialog says is
 * what the server holds. It offers to cancel only an order that still can be.
 */
function CancelDialog({
  orderId,
  number,
  reasonField,
  onClose,
  onConfirm,
}: {
  reasonField?: FieldDefinition;
  orderId: string;
  number: string;
  onClose: (read: RecordEnvelope | null) => void;
  onConfirm: (reason: string | undefined) => void;
}) {
  const [reason, setReason] = useState<string>();
  const [read, setRead] = useState<RecordEnvelope | 'failed' | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    void (async () => {
      let next: RecordEnvelope | 'failed' = 'failed';
      try {
        const res = await fetch(`/api/objects/Order/records/${encodeURIComponent(orderId)}`, {
          cache: 'no-store',
        });
        if (res.ok) next = sqlOrderToEnvelope((await res.json()) as SqlOrder);
      } catch {
        // Said below, with a way to try again.
      }
      if (live) setRead(next);
    })();
    return () => {
      live = false;
    };
  }, [orderId, attempt]);

  const order = read === 'failed' ? null : read;
  const status = order?.data.status;
  const cancellable = orderSteps(order?.data.steps).includes('cancel');
  const close = () => onClose(order);

  return (
    <Modal
      open
      onClose={close}
      title={`¿Cancelar ${number}?`}
      description="Un pedido cancelado no se puede reabrir."
      size="sm"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={close} className={recordActionClass('secondary')}>
            Volver
          </button>
          {order && !cancellable ? null : (
            <button
              type="button"
              disabled={!order}
              onClick={() => onConfirm(reason)}
              className="inline-flex min-h-11 items-center justify-center rounded-md border border-status-danger bg-status-danger px-3 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2 disabled:opacity-50 sm:min-h-9"
            >
              Cancelar pedido
            </button>
          )}
        </div>
      }
    >
      {read === 'failed' ? (
        <p role="alert" className="text-sm text-status-danger">
          No se pudo revisar el pedido.{' '}
          <button
            type="button"
            className="min-h-11 font-semibold underline sm:min-h-0"
            onClick={() => {
              setRead(null);
              setAttempt((n) => n + 1);
            }}
          >
            Reintentar
          </button>
        </p>
      ) : (
        <p className="text-sm text-text-main" aria-live="polite">
          {!order
            ? 'Revisando el pedido…'
            : cancellable
              ? stockReturn(status, order.data)
              : status === 'cancelado'
                ? 'Este pedido ya está cancelado.'
                : status === 'borrador' || status === 'confirmado'
                  ? 'No podés cancelar este pedido.'
                : `Este pedido ya está ${String(status)} y no se puede cancelar.`}
        </p>
      )}
      {cancellable && reasonField?.editable ? (
        <div className="record-form mt-4 space-y-1.5">
          <label
            htmlFor={`field-${reasonField.apiName}`}
            className="block text-sm font-semibold text-text-main"
          >
            {reasonField.label} (opcional)
          </label>
          <FieldRenderer
            field={reasonField}
            value={reason}
            mode="edit"
            onChange={(next) => setReason(typeof next === 'string' ? next : undefined)}
          />
        </div>
      ) : null}
    </Modal>
  );
}

/** What a refused step says. A busy company can be tried again as it was. */
async function refusal(res: Response): Promise<{ text: string; busy: boolean }> {
  const body = (await res.json().catch(() => ({}))) as {
    code?: unknown;
    message?: unknown;
  };
  const code = typeof body.code === 'string' ? body.code : '';
  if (code === 'BUSY') return { text: userMessage(body, 'No se guardó nada. Probá de nuevo en unos segundos.'), busy: true };
  return {
    text:
      errorCopyForCode(code) ??
      (code ? humanizeErrorCode(code) : 'No se pudo completar la acción. Intentá de nuevo.'),
    busy: false,
  };
}

export default function OrderStatusActions({
  orderId,
  status,
  steps,
  onDone,
  data,
  saving = false,
  onStale,
  reasonField,
}: OrderStatusActionsProps) {
  const [asking, setAsking] = useState(false);
  const blockedId = useId();
  const router = useRouter();
  const [pending, setPending] = useState<OrderStatusAction | null>(null);
  const [error, setError] = useState<{ text: string; again?: () => void } | null>(null);
  const actions = orderSteps(steps);
  if (actions.length === 0) return null;
  const blocked = actions.includes('confirm') ? confirmBlock(data) : undefined;
  const number = typeof data?.orderNumber === 'string' ? data.orderNumber : 'el pedido';

  async function run(action: OrderStatusAction, cancelReason?: string) {
    setPending(action);
    setError(null);
    try {
      const res = await fetch(
        `/api/orders/${encodeURIComponent(orderId)}/actions/${action}`,
        cancelReason
          ? {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ cancelReason }),
            }
          : { method: 'POST' },
      );
      if (!res.ok) {
        const { text, busy } = await refusal(res);
        setError({ text, again: busy ? () => void run(action, cancelReason) : undefined });
        return;
      }
      (onDone ?? (() => router.refresh()))();
    } catch {
      setError({ text: 'No se pudo contactar el servidor. Intentá de nuevo.' });
    } finally {
      setPending(null);
    }
  }

  return (
    // Its buttons sit in the action row of the header, next to the others.
    <div className="contents" data-testid="order-status-actions">
      {actions.map((action) => {
        const variant = isNextOrderStep(action) ? 'primary' : 'secondary';
        return (
          <button
            key={action}
            type="button"
            disabled={pending !== null || saving || (action === 'confirm' && Boolean(blocked))}
            aria-describedby={action === 'confirm' && blocked ? blockedId : undefined}
            onClick={() => (action === 'cancel' ? setAsking(true) : void run(action))}
            data-testid={`order-action-${action}`}
            data-variant={variant}
            className={recordActionClass(variant)}
          >
            {pending === action ? 'Procesando…' : LABELS[action]}
          </button>
        );
      })}
      {blocked ? (
        <p id={blockedId} className="sr-only">
          {blocked}
        </p>
      ) : null}
      {asking ? (
        <CancelDialog
          orderId={orderId}
          number={number}
          onClose={(read) => {
            setAsking(false);
            if (!read || read.data.status === status) return;
            if (onStale) onStale(read);
            else (onDone ?? (() => router.refresh()))();
          }}
          reasonField={reasonField}
          onConfirm={(reason) => {
            setAsking(false);
            void run('cancel', reason);
          }}
        />
      ) : null}
      {error ? (
        <p role="alert" className="w-full text-sm text-status-danger" data-testid="order-action-error">
          {error.text}
          {error.again ? (
            <button type="button" className={`ml-2 ${recordActionClass('secondary')}`} onClick={error.again}>
              Probar de nuevo
            </button>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

/** OrderStatusActions fed with the grants of the surrounding PermissionProvider (EntityScreen's). */
export function ConnectedOrderStatusActions(
  props: Omit<OrderStatusActionsProps, 'steps' | 'saving' | 'onStale'>,
) {
  const change = useRecordChange();
  return (
    <OrderStatusActions {...props} steps={props.data?.steps} saving={change?.saving} onStale={change?.apply} />
  );
}
