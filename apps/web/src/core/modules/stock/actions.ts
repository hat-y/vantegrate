'use server';

import { backServerFetch } from '@/core/lib/backServerFetch';
import { actionFailure } from '@/core/components/entity/actionErrors';
import type {
  StockAdjustmentDto,
  StockAdjustmentRequest,
  StockMovementPageDto,
} from '@vantegrate/api-types';

export type AdjustStockResult = { kind: 'ok'; quantity: number } | { kind: 'error'; error: string };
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
    return { kind: 'error', ...actionFailure(err, 'No se pudo ajustar el stock. Intentá de nuevo.') };
  }
}

export async function stockMovementsAction(
  recordId: string,
  cursor?: string,
): Promise<StockMovementsResult> {
  try {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    const page = await backServerFetch<StockMovementPageDto>(
      `${path(recordId)}/stock-movements${query}`,
    );
    return { kind: 'ok', ...page };
  } catch (err) {
    return { kind: 'error', ...actionFailure(err, 'No se pudieron cargar los movimientos.') };
  }
}
