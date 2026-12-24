'use server';

import { backServerFetch } from '@/core/lib/backServerFetch';
import { actionFailure } from '@/core/components/entity/actionErrors';
import { LOST_ADJUSTMENT } from './lostAdjustment';
import { answerLost } from '@/core/lib/errors/userError';
import type {
  StockAdjustmentDto,
  StockAdjustmentRequest,
  StockMovementPageDto,
} from '@vantegrate/api-types';

export type AdjustStockResult =
  | { kind: 'ok'; quantity: number }
  | { kind: 'error'; error: string; lost?: boolean };
export type StockMovementsResult =
  | ({ kind: 'ok' } & StockMovementPageDto)
  | { kind: 'error'; error: string };

const path = (recordId: string) => `/sellium/products/${encodeURIComponent(recordId)}`;

export async function adjustStockAction(
  recordId: string,
  input: StockAdjustmentRequest,
): Promise<AdjustStockResult> {
  try {
    const done = await backServerFetch<StockAdjustmentDto>(`${path(recordId)}/stock-adjustments`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return { kind: 'ok', quantity: done.quantity };
  } catch (err) {
    const failure = actionFailure(err, 'No se pudo ajustar el stock. Intentá de nuevo.');
    // «Entró mercadería» sent twice adds twice.
    return { kind: 'error', ...failure, ...(answerLost(err) ? { error: LOST_ADJUSTMENT, lost: true } : {}) };
  }
}

export interface MovementsQuery {
  /** `what`, `when`, `change` or `left`; `-` descending. Newest first without it. */
  sort?: string;
  reason?: string;
  /** Days, `YYYY-MM-DD`, both included. */
  from?: string;
  to?: string;
}

export async function stockMovementsAction(
  recordId: string,
  cursor?: string,
  wanted: MovementsQuery = {},
): Promise<StockMovementsResult> {
  try {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries({ cursor, ...wanted })) {
      if (value) params.set(name, value);
    }
    const query = params.size > 0 ? `?${params}` : '';
    const page = await backServerFetch<StockMovementPageDto>(
      `${path(recordId)}/stock-movements${query}`,
    );
    return { kind: 'ok', ...page };
  } catch (err) {
    return { kind: 'error', ...actionFailure(err, 'No se pudieron cargar los movimientos.') };
  }
}
