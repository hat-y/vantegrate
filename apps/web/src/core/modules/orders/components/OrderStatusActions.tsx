'use client';

/**
 * Status action buttons of one Pedido (confirm / ship / deliver / cancel / rollback), driven by
 * the current status and the caller's effective grants. Fail-closed: without `orders:edit`
 * nothing renders, and `rollback` also needs `orders:modify_all` (T57). The BFF and the backend
 * repeat every check; failures show the Spanish copy of the error code (STOCK_INSUFFICIENT,
 * INVALID_STATE_TRANSITION, ...).
 *
 * Lives next to OrderLineItemsEditor so the generic entity boundary stays free of Order UI.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  availableOrderActions,
  isNextOrderStep,
  type OrderStatusAction,
} from '@/core/lib/registry/sqlOrderHelpers';
import { usePermissions } from '@/core/components/entity/PermissionProvider';
import { errorCopyForCode, humanizeErrorCode } from '@/core/lib/errors/errorCopy';
import { recordActionClass } from '@/core/components/entity/RecordHeader';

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
  /** Effective `/me` grants (`resource:action`). */
  grants: readonly string[] | null | undefined;
  /** Called after a successful action; defaults to refreshing the route. */
  onDone?: () => void;
}

async function errorMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as {
    code?: unknown;
    message?: unknown;
  };
  const code = typeof body.code === 'string' ? body.code : '';
  return (
    errorCopyForCode(code) ??
    (code ? humanizeErrorCode(code) : 'No se pudo completar la acción. Intentá de nuevo.')
  );
}

export default function OrderStatusActions({
  orderId,
  status,
  grants,
  onDone,
}: OrderStatusActionsProps) {
  const router = useRouter();
  const [pending, setPending] = useState<OrderStatusAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const actions = availableOrderActions(status, grants);
  if (actions.length === 0) return null;

  async function run(action: OrderStatusAction) {
    setPending(action);
    setError(null);
    try {
      const res = await fetch(
        `/api/orders/${encodeURIComponent(orderId)}/actions/${action}`,
        { method: 'POST' },
      );
      if (!res.ok) {
        setError(await errorMessage(res));
        return;
      }
      (onDone ?? (() => router.refresh()))();
    } catch {
      setError('No se pudo contactar el servidor. Intentá de nuevo.');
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
            disabled={pending !== null}
            onClick={() => void run(action)}
            data-testid={`order-action-${action}`}
            data-variant={variant}
            className={recordActionClass(variant)}
          >
            {pending === action ? 'Procesando…' : LABELS[action]}
          </button>
        );
      })}
      {error ? (
        <p role="alert" className="w-full text-sm text-status-danger" data-testid="order-action-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** OrderStatusActions fed with the grants of the surrounding PermissionProvider (EntityScreen's). */
export function ConnectedOrderStatusActions(
  props: Omit<OrderStatusActionsProps, 'grants'>,
) {
  const { grants } = usePermissions();
  return <OrderStatusActions {...props} grants={grants} />;
}
