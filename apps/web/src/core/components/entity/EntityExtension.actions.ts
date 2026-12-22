'use server';

// ---------------------------------------------------------------------------
// EntityExtension.actions.ts — server actions for the Order status state
// machine. Each action calls customObjectsClient.patchRecord with the target
// status. Errors surface as { kind: 'error', error: string }; success is
// { kind: 'ok' }.
//
// These actions are intentionally co-located with EntityExtension (not in
// orders/actions.ts) so the extension seam owns its data plane without
// coupling to the legacy orders module. The legacy orders/actions.ts remains
// byte-identical per REQ-NEG-004.
// ---------------------------------------------------------------------------

import { patchRecord } from '@/core/lib/customObjectsClient';
import { actionFailure } from './actionErrors';

// ---------------------------------------------------------------------------
// Result type
// ---------------------------------------------------------------------------

export interface ExtensionActionResult {
  kind: 'ok' | 'error';
  error?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function errorResult(e: unknown): ExtensionActionResult {
  return { kind: 'error', ...actionFailure(e, 'No se pudo ejecutar la acción. Intentá de nuevo.') };
}

// ---------------------------------------------------------------------------
// Actions — one per valid status transition target
// ---------------------------------------------------------------------------

export async function confirmOrderAction(
  recordId: string,
): Promise<ExtensionActionResult> {
  try {
    await patchRecord({
      apiName: 'Order',
      recordId,
      data: { status: 'confirmado' },
    });
    return { kind: 'ok' };
  } catch (e) {
    return errorResult(e);
  }
}

export async function cancelOrderAction(
  recordId: string,
): Promise<ExtensionActionResult> {
  try {
    await patchRecord({
      apiName: 'Order',
      recordId,
      data: { status: 'cancelado' },
    });
    return { kind: 'ok' };
  } catch (e) {
    return errorResult(e);
  }
}

export async function shipOrderAction(
  recordId: string,
): Promise<ExtensionActionResult> {
  try {
    await patchRecord({
      apiName: 'Order',
      recordId,
      data: { status: 'enviado' },
    });
    return { kind: 'ok' };
  } catch (e) {
    return errorResult(e);
  }
}

export async function deliverOrderAction(
  recordId: string,
): Promise<ExtensionActionResult> {
  try {
    await patchRecord({
      apiName: 'Order',
      recordId,
      data: { status: 'entregado' },
    });
    return { kind: 'ok' };
  } catch (e) {
    return errorResult(e);
  }
}
